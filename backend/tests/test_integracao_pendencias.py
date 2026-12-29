"""Leitura das OS pelo módulo Pendências SIGE do Clavis."""
import uuid
from datetime import datetime, timezone
from decimal import Decimal

import httpx
import pytest
from fastapi import FastAPI

from app.config import settings
from app.database import get_db
from app.models import OrdemServico, OsItemLinha, User, VeiculoSnapshot
from app.routers import integracao_pendencias

URL = "/api/integracoes/pendencias-sige/os"


@pytest.fixture
async def http(db, monkeypatch):
    monkeypatch.setattr(settings, "MANUTENCAO_CAIXA_SYNC_SECRET", "s")
    app = FastAPI()
    app.include_router(integracao_pendencias.router, prefix="/api")

    async def _db():
        yield db

    app.dependency_overrides[get_db] = _db
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://t") as c:
        yield c


async def test_sem_segredo(http):
    assert (await http.get(URL)).status_code == 401


async def test_lista_so_o_que_interessa(http, db):
    u = User(email="a@a", nome="A", role="admin", senha_hash="x")
    v = VeiculoSnapshot(veiculo_patrimonial_id=1, placa="TAW7I29", modelo="Strada", tipo="carro", km_atual=10, filial_id=200)
    db.add_all([u, v])
    await db.flush()

    def nova(**k):
        return OrdemServico(request_id=uuid.uuid4(), veiculo_id=v.id, filial_id=200, km_veiculo=10, aberto_por_user_id=u.id,
                            data_abertura=datetime.now(timezone.utc), **{"tipo_os": "corretiva_manual", **k})

    boa = nova(status="encerrada", descricao_problema="Pneu. Pago em 03/12/2026: R$ 30,00 (SIGE 005890950).", valor_total=Decimal("30.00"), data_encerramento=datetime.now(timezone.utc))
    db.add_all([boa, nova(status="cancelada"), nova(status="rascunho"), nova(status="encerrada", tipo_os="troca_oleo")])
    await db.flush()
    db.add(OsItemLinha(os_id=boa.id, tipo_item="servico", descricao="Conserto de pneu", quantidade=1,
                       valor_unitario=Decimal("30"), subtotal=Decimal("30")))
    await db.commit()
    db.expire_all()

    r = (await http.get(URL, headers={"X-Sync-Secret": "s"})).json()
    assert [(o["id"], o["placa"], o["valor"], o["servico"]) for o in r["os"]] == [(boa.id, "TAW7I29", 30.0, "Conserto de pneu")]
    assert r["os"][0]["chave"] == "005890950"
    assert r["os"][0]["encerrada_em"] and r["veiculos"][0]["placa"] == "TAW7I29"
