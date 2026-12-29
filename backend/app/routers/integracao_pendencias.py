"""Leitura para o módulo Pendências SIGE do Clavis (só lê, nunca grava).

O Clavis cruza os pagamentos de conserto do SIGE com as OS daqui. Quem chama é o
backend do Clavis, com o mesmo X-Sync-Secret da integração do Caixa Interno.

  GET /api/integracoes/pendencias-sige/os   {"os": [...], "veiculos": [...]}

Troca de óleo fica fora: é espelho do módulo Troca de Óleo e tem conta própria no SIGE.
"""
from __future__ import annotations

import re
from datetime import date, timedelta
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from ..database import get_db
from ..models import OrdemServico, VeiculoSnapshot
from .integracao_caixa import require_secret

router = APIRouter(
    prefix="/integracoes/pendencias-sige", tags=["integracao-pendencias"],
    dependencies=[Depends(require_secret)],
)

_BR = ZoneInfo("America/Sao_Paulo")


def _dia(dt) -> str | None:
    if dt is None:
        return None
    return (dt.astimezone(_BR) if dt.tzinfo else dt).date().isoformat()


def _chave(o: OrdemServico) -> str | None:
    """Pagamento do SIGE que deu origem à OS: a tela de OS nova grava "(SIGE 005890294)" na descrição."""
    m = re.search(r"\(SIGE (\d{6,12})\)", o.descricao_problema or "")
    return m.group(1) if m else None


def _servico(o: OrdemServico) -> str:
    itens = ", ".join(i.descricao.strip() for i in o.itens if (i.descricao or "").strip())
    txt = itens or (o.descricao_itens_original or "") or (o.descricao_problema or "") or (o.categoria or "")
    return " ".join(txt.split())[:160]


@router.get("/os")
async def listar(dias: int = Query(default=400, ge=30, le=6000), db: AsyncSession = Depends(get_db)):
    corte = date.today() - timedelta(days=dias)
    linhas = (await db.execute(
        select(OrdemServico)
        .options(selectinload(OrdemServico.veiculo), selectinload(OrdemServico.oficina),
                 selectinload(OrdemServico.itens))
        .where(OrdemServico.deleted_at.is_(None), OrdemServico.tipo_os != "troca_oleo",
               OrdemServico.status.notin_(("rascunho", "cancelada")),
               OrdemServico.data_abertura >= corte)
        .order_by(OrdemServico.id)
    )).scalars().all()
    veics = (await db.execute(select(VeiculoSnapshot).order_by(VeiculoSnapshot.placa))).scalars().all()
    return {
        "os": [{
            "id": o.id, "placa": o.veiculo.placa if o.veiculo else "", "data": _dia(o.data_abertura),
            "encerrada_em": _dia(o.data_encerramento), "status": o.status, "valor": float(o.valor_total or 0),
            "oficina": o.oficina.nome if o.oficina else "", "servico": _servico(o),
            "garantia": bool(o.encerrada_em_garantia), "chave": _chave(o),
        } for o in linhas],
        "veiculos": [{"placa": v.placa, "modelo": v.modelo, "tipo": v.tipo, "filial": v.filial_id,
                      "ativo": bool(v.ativo)} for v in veics],
    }
