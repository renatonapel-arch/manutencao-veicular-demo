"""Timeline unificada do veículo — 3 fontes (OS + Troca Óleo + Checklist V2) — async."""
from datetime import datetime, timedelta
from decimal import Decimal
from typing import List

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from ..database import get_db
from ..dependencies import check_filial_access, get_current_user
from ..models import OrdemServico, User, VeiculoSnapshot
from ..schemas import TimelineItem, VeiculoOut, VeiculoTimeline

router = APIRouter(prefix="/veiculos", tags=["timeline"])


@router.get("/{veiculo_id}/timeline", response_model=VeiculoTimeline)
async def get_timeline(
    veiculo_id: int,
    user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    v = await db.get(VeiculoSnapshot, veiculo_id)
    if not v:
        raise HTTPException(404, "Veículo não encontrado")
    if not check_filial_access(user, v.filial_id):
        raise HTTPException(403, "Cross-filial denied")

    warnings: List[str] = []
    items: List[TimelineItem] = []

    # ---- Fonte 1: OS-Manutenção ----
    try:
        stmt = (
            select(OrdemServico)
            .options(selectinload(OrdemServico.oficina))
            .where(
                OrdemServico.veiculo_id == veiculo_id,
                OrdemServico.deleted_at.is_(None),
                OrdemServico.status != "rascunho",
                OrdemServico.tipo_os != "troca_oleo",
            )
            .order_by(OrdemServico.data_abertura.desc())
            .limit(50)
        )
        oss = list((await db.execute(stmt)).scalars().all())
        for o in oss:
            items.append(TimelineItem(
                tipo="os_manutencao",
                data=o.data_abertura,
                titulo=f"OS #{o.id} · {o.descricao_problema or 'manutenção'}",
                descricao=f"{o.oficina.nome if o.oficina else '—'} · km {o.km_veiculo:,}".replace(",", "."),
                valor=o.valor_total,
                subtipo=o.tipo_os,
                status=o.status,
                oficina=o.oficina.nome if o.oficina else None,
                economia=o.economia_napel_total if o.economia_napel_total else None,
                ref_id=o.id,
            ))
    except Exception as e:
        warnings.append(f"OS-Manutenção indisponível: {e}")

    # ---- Fonte 2: Troca de óleo (OS espelhada do módulo Troca de Óleo) ----
    custo_oleo_12m = Decimal("0")
    try:
        trocas = list((await db.execute(
            select(OrdemServico)
            .where(
                OrdemServico.veiculo_id == veiculo_id,
                OrdemServico.deleted_at.is_(None),
                OrdemServico.tipo_os == "troca_oleo",
            )
            .order_by(OrdemServico.data_abertura.desc())
        )).scalars().all())
        um_ano = datetime.utcnow() - timedelta(days=365)
        custo_oleo_12m = sum(
            (t.valor_total for t in trocas if t.data_abertura.replace(tzinfo=None) >= um_ano), Decimal("0"),
        )
        for t in trocas[:30]:
            oficina = (t.origem_dados or {}).get("oficina")
            items.append(TimelineItem(
                tipo="troca_oleo",
                data=t.data_abertura,
                titulo=f"OS #{t.id} · Troca de óleo",
                descricao=f"{oficina or '—'} · km {t.km_veiculo:,}".replace(",", "."),
                valor=t.valor_total,
                status=t.status,
                oficina=oficina,
                ref_id=t.id,
            ))
    except Exception as e:
        warnings.append(f"Trocas de óleo temporariamente indisponíveis: {e}")

    # ---- Fonte 3: Checklist V2 (mensal) ----
    try:
        from ..models import ChecklistVeiculo
        checklists = list((await db.execute(
            select(ChecklistVeiculo)
            .where(
                ChecklistVeiculo.veiculo_id == veiculo_id,
                ChecklistVeiculo.deleted_at.is_(None),
            )
            .order_by(ChecklistVeiculo.data_checklist.desc())
            .limit(30)
        )).scalars().all())
        for c in checklists:
            itens = c.itens_status or {}
            n_prob = sum(1 for v in itens.values() if v == "PROBLEMA")
            n_ok = sum(1 for v in itens.values() if v == "OK")
            titulo = f"Checklist mensal · {n_ok} OK · {n_prob} problema{'s' if n_prob != 1 else ''}"
            items.append(TimelineItem(
                tipo="checklist_v2",
                data=c.data_checklist,
                titulo=titulo,
                descricao=f"km {c.km_veiculo:,}".replace(",", ".") + (f" · gerou {len(c.os_geradas or [])} OS" if c.os_geradas else ""),
                subtipo=c.tipo_veiculo,
                status="ok" if n_prob == 0 else "warn",
                ref_id=c.id,
            ))
    except Exception as e:
        warnings.append(f"Checklists indisponíveis: {e}")

    # ---- Fonte 4: Patrimonial (CRLV) ----
    if v.vencimento_crlv:
        items.append(TimelineItem(
            tipo="patrimonial",
            data=datetime.combine(v.vencimento_crlv, datetime.min.time()) - timedelta(days=365),
            titulo=f"CRLV vigente — vence em {v.vencimento_crlv.isoformat()}",
            descricao="via Cadastro Veicular",
            status="ok",
            ref_id=v.id,
        ))

    # Achata tz pra ordenação
    items.sort(key=lambda x: x.data.replace(tzinfo=None), reverse=True)

    # KPIs
    total_os = sum(1 for i in items if i.tipo == "os_manutencao")
    cutoff = datetime.utcnow() - timedelta(days=365)
    custo_12m = sum(
        (i.valor or Decimal("0")) for i in items
        if i.tipo == "os_manutencao" and i.data.replace(tzinfo=None) >= cutoff
    )
    cpk = (custo_12m / max(v.km_atual, 1)) if v.km_atual else Decimal("0")

    return VeiculoTimeline(
        veiculo=VeiculoOut.model_validate(v),
        items=items, warnings=warnings,
        total_os=total_os, custo_12m=custo_12m, custo_oleo_12m=custo_oleo_12m,
        cpk=Decimal(str(round(float(cpk), 2))),
    )
