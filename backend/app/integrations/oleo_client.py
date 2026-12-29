"""Cliente HTTP async do app Troca de Óleo (troca-oleo.napel.com.br).

Padrão de auth: X-Sync-Secret (assim como caixa_interno do Clavis usa).
Cache local com TTL curto (30s por veículo, 5min para oficinas).
"""
from __future__ import annotations

import logging
import time
import uuid
from datetime import date, datetime, timezone
from decimal import Decimal
from typing import Any, Optional

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from ..config import settings
from ..models import (
    AuditoriaOs, OficinaPadronizada, OrdemServico, OsItemLinha, User, VeiculoSnapshot,
)
from .oficinas_norm import normalize_office

log = logging.getLogger("manutencao.oleo")

_OFIC_CACHE: dict[str, Any] = {"data": None, "ts": 0.0}
_OLEO_CACHE: dict[int, tuple[float, list[dict]]] = {}
_TTL_OFIC = 300  # 5 min
_TTL_OLEO = 30   # 30 s

ORIGEM_OLEO = "troca_oleo"
LIMITE_TROCAS = 2000  # teto do endpoint do Troca de Óleo
MAX_REMOCOES = 5


async def _get_oleo(path: str, params: Optional[dict] = None) -> Optional[dict]:
    """Baixo nível: GET async no Troca-Óleo com X-Sync-Secret."""
    url_base = getattr(settings, "TROCA_OLEO_URL", None) or getattr(settings, "OLEO_BASE_URL", None)
    secret = getattr(settings, "TROCA_OLEO_SYNC_SECRET", None)
    if not url_base or not secret:
        log.warning("TROCA_OLEO_URL/SECRET não configurados")
        return None
    url = f"{url_base.rstrip('/')}{path}"
    headers = {"X-Sync-Secret": secret, "Accept": "application/json"}
    try:
        async with httpx.AsyncClient(timeout=8.0) as c:
            r = await c.get(url, params=params, headers=headers)
        if r.status_code != 200:
            log.warning("Troca-Óleo HTTP %s em %s", r.status_code, path)
            return None
        return r.json()
    except Exception as exc:
        log.warning("Troca-Óleo falhou em %s: %s", path, exc)
        return None


async def listar_oficinas() -> list[dict]:
    """GET /oficinas/list — catálogo padronizado compartilhado.

    Payload esperado: {oficinas: [{nome, nome_normalizado, cnpj?, cidade?, uf?, ...}]}
    Se troca-óleo ainda não expõe (endpoint em construção), retorna cache antigo.
    """
    now = time.time()
    if _OFIC_CACHE["data"] and (now - _OFIC_CACHE["ts"]) < _TTL_OFIC:
        return _OFIC_CACHE["data"]

    data = await _get_oleo("/api/v1/oficinas/list")
    oficinas = (data or {}).get("oficinas", [])
    if oficinas:
        _OFIC_CACHE["data"] = oficinas
        _OFIC_CACHE["ts"] = now
    return oficinas or (_OFIC_CACHE["data"] or [])


async def fetch_oil_changes() -> list[dict]:
    """GET /admin/oil-changes — lista global de trocas."""
    data = await _get_oleo("/api/v1/oil-data/changes", params={"limit": LIMITE_TROCAS})
    if isinstance(data, list):
        return data
    return (data or {}).get("changes", []) or []


async def fetch_oil_changes_by_vehicle(vehicle_id: int) -> list[dict]:
    """Cache 30s por veículo (v3 fix: era comentado mas não implementado)."""
    now = time.time()
    if vehicle_id in _OLEO_CACHE:
        ts, cached = _OLEO_CACHE[vehicle_id]
        if now - ts < _TTL_OLEO:
            return cached
    data = await _get_oleo(f"/api/v1/oil-data/changes/by-vehicle/{vehicle_id}")
    trocas = data if isinstance(data, list) else ((data or {}).get("changes", []))
    _OLEO_CACHE[vehicle_id] = (now, trocas)
    return trocas or []


async def fetch_odometer_logs() -> list[dict]:
    """GET /admin/odometer-logs — km registrado pelo motorista."""
    data = await _get_oleo("/api/v1/oil-data/odometer")
    if isinstance(data, list):
        return data
    return (data or {}).get("logs", []) or []


def _parse_iso(s: Optional[str]) -> Optional[datetime]:
    if not s:
        return None
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00"))
    except Exception:
        return None


def _data_da_troca(t: dict) -> Optional[datetime]:
    """Dia da troca ao meio-dia UTC: em Brasília (UTC-3) continua no mesmo dia."""
    try:
        d = date.fromisoformat(str(t.get("data_troca") or t.get("created_at"))[:10])
    except ValueError:
        return None
    return datetime(d.year, d.month, d.day, 12, tzinfo=timezone.utc)


async def espelhar_trocas_como_os(db: AsyncSession) -> dict:
    """Cada troca registrada no módulo Troca de Óleo vira 1 OS `troca_oleo` já encerrada.

    O Troca de Óleo é o dono do dado: aqui é só espelho (chave = id da troca).
    Corrigiu lá, corrige aqui; apagou lá, sai daqui. OS excluída à mão aqui não volta.
    Sem WhatsApp. O custo fica fora dos números de conserto (ver dashboard/timeline).
    """
    remotas = await fetch_oil_changes()
    out = {"os_oleo_criadas": 0, "os_oleo_atualizadas": 0, "os_oleo_removidas": 0,
           "sem_veiculo": 0, "total_remoto_trocas": len(remotas)}
    if not remotas:  # Troca de Óleo fora do ar: não mexe em nada
        return out

    user = (await db.execute(select(User).where(User.email == "hudson@napel.local"))).scalar_one_or_none()
    if not user:
        user = (await db.execute(select(User).where(User.role == "admin").limit(1))).scalars().first()
    if not user:
        raise RuntimeError("Nenhum usuário admin cadastrado: não dá para atribuir a OS")

    veiculos = {v.frota_external_id: v for v in (await db.execute(
        select(VeiculoSnapshot).where(VeiculoSnapshot.frota_external_id.is_not(None))
    )).scalars()}
    oficinas = {o.nome_normalizado: o.id for o in (await db.execute(
        select(OficinaPadronizada).where(OficinaPadronizada.nome_normalizado.is_not(None))
    )).scalars()}
    existentes = {o.origem_ref: o for o in (await db.execute(
        select(OrdemServico).options(selectinload(OrdemServico.itens))
        .where(OrdemServico.origem == ORIGEM_OLEO)
    )).scalars()}

    for t in sorted(remotas, key=lambda x: x["id"]):  # da mais antiga para a mais nova
        ref, quando = str(t["id"]), _data_da_troca(t)
        veic = veiculos.get(str(t.get("vehicle_id")))
        if not veic or not quando:
            out["sem_veiculo"] += 1
            continue
        valor = Decimal(str(t.get("valor") or 0)).quantize(Decimal("0.01"))
        km = t.get("km_troca") or 0
        nome = t.get("oficina_nome")
        campos = {
            "veiculo_id": veic.id, "km_veiculo": km, "valor_total": valor,
            "data_abertura": quando, "data_encerramento": quando,
            "oficina_id": oficinas.get(normalize_office(nome)) if nome else None,
            "descricao_problema": f"Troca de óleo{f' na {nome}' if nome else ''}",
            "origem_dados": {
                "data": quando.date().isoformat(), "oficina": nome, "cidade": t.get("oficina_cidade"),
                "km": km, "valor_total": str(valor), "sem_valor": not valor,
                "observacao": t.get("observacao"),
            },
        }
        os_ = existentes.get(ref)
        if os_ is None:
            os_ = OrdemServico(
                request_id=uuid.uuid4(), filial_id=veic.filial_id, aberto_por_user_id=user.id,
                tipo_os="troca_oleo", categoria="Troca de óleo", status="encerrada",
                tipo_destino="oficina_terceirizada", km_api_snapshot=km,
                desconto_ajuste=Decimal("0"), economia_napel_total=Decimal("0"),
                origem=ORIGEM_OLEO, origem_ref=ref, **campos,
            )
            os_.itens = [OsItemLinha(
                tipo_item="servico", descricao="Troca de óleo", quantidade=Decimal("1"),
                valor_unitario=valor, subtotal=valor, garantia_dias=0,
            )]
            db.add(os_)
            await db.flush()
            db.add(AuditoriaOs(os_id=os_.id, operacao="criada-via-troca-oleo", filial_id=os_.filial_id,
                               motivo=f"Troca #{ref} do módulo Troca de Óleo"))
            out["os_oleo_criadas"] += 1
        elif os_.deleted_at is None and os_.origem_dados | {"veiculo": os_.veiculo_id} != (
            campos["origem_dados"] | {"veiculo": veic.id}
        ):
            if os_.veiculo_id != veic.id:
                os_.filial_id = veic.filial_id
            for k, v in campos.items():
                setattr(os_, k, v)
            for it in os_.itens:
                it.valor_unitario = it.subtotal = valor
            db.add(AuditoriaOs(os_id=os_.id, operacao="atualizada-via-troca-oleo", filial_id=os_.filial_id,
                               motivo="Registro corrigido no módulo Troca de Óleo"))
            out["os_oleo_atualizadas"] += 1

    # Apagadas lá. Muitas de uma vez = resposta estranha da origem: não apaga, só avisa.
    refs = {str(t["id"]) for t in remotas}
    sumiram = [o for r, o in existentes.items() if r not in refs and o.deleted_at is None]
    if len(remotas) >= LIMITE_TROCAS or len(sumiram) > MAX_REMOCOES:
        if sumiram:
            log.warning("Espelho do óleo: %d trocas sumiram da origem; nada removido", len(sumiram))
    else:
        for o in sumiram:
            o.deleted_at = datetime.utcnow()
            db.add(AuditoriaOs(os_id=o.id, operacao="removida-via-troca-oleo", filial_id=o.filial_id,
                               motivo="Registro apagado no módulo Troca de Óleo"))
        out["os_oleo_removidas"] = len(sumiram)

    await db.commit()
    log.info("Espelho do óleo: %s", out)
    return out


async def sync_trocas_oleo(db: AsyncSession) -> dict:
    """Botão do admin: espelha as trocas como OS + atualiza km_atual via odometer-logs."""
    espelho = await espelhar_trocas_como_os(db)
    logs_remotos = await fetch_odometer_logs()
    km_atualizado = 0

    # Atualiza km_atual com a leitura mais recente por veículo
    km_por_veiculo: dict[str, tuple[int, datetime]] = {}
    for log_item in logs_remotos:
        vid = log_item.get("vehicle_id")
        km = log_item.get("km_declarada")
        dt = _parse_iso(log_item.get("created_at"))
        if not (vid and km and dt):
            continue
        cur = km_por_veiculo.get(vid)
        if not cur or dt > cur[1]:
            km_por_veiculo[vid] = (km, dt)

    for vid, (km, dt) in km_por_veiculo.items():
        stmt_v = select(VeiculoSnapshot).where(
            VeiculoSnapshot.frota_external_id == str(vid)
        )
        veic = (await db.execute(stmt_v)).scalar_one_or_none()
        if veic and km > (veic.km_atual or 0):
            veic.km_atual = km
            veic.data_sincronismo = datetime.utcnow()
            km_atualizado += 1

    await db.commit()
    log.info("Sync Óleo: %d km atualizados", km_atualizado)
    return {
        **espelho,
        "km_atualizado": km_atualizado,
        "total_remoto_logs": len(logs_remotos),
    }
