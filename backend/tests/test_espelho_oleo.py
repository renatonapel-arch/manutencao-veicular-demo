"""Troca de óleo do módulo dela vira OS `troca_oleo` encerrada, sem entrar no custo de conserto."""
from decimal import Decimal

import pytest
from sqlalchemy import select

from app.integrations import oleo_client
from app.models import AuditoriaOs, OficinaPadronizada, OrdemServico, VeiculoSnapshot
from app.routers import dashboard, ordem_servico, timeline


def troca(id=1, vid="abc", valor=45.0, km=1000, dia="2026-12-18", oficina="DIDA MOTOS"):
    return {"id": id, "vehicle_id": vid, "vehicle_placa": "X", "km_troca": km, "data_troca": dia,
            "oficina_nome": oficina, "oficina_cidade": "MARINGÁ", "valor": valor, "observacao": None}


@pytest.fixture
async def cena(db, admin_user, monkeypatch):
    for i, ext in ((1, "abc"), (2, "def")):
        db.add(VeiculoSnapshot(id=i, veiculo_patrimonial_id=i, frota_external_id=ext, placa=f"PLA{i}A11",
                               modelo="M", tipo="moto", km_atual=1, filial_id=i, ativo=True))
    db.add(OficinaPadronizada(nome="DIDA", nome_normalizado="DIDA", ativa=True))
    await db.commit()
    remoto = []

    async def fake():
        return list(remoto)
    monkeypatch.setattr(oleo_client, "fetch_oil_changes", fake)
    return remoto


async def _os(db):
    return list((await db.execute(select(OrdemServico).order_by(OrdemServico.id))).scalars())


async def test_cria_encerrada_e_nao_duplica(db, cena):
    cena += [troca(1), troca(2, valor=None), troca(3, vid="nao-existe")]
    r = await oleo_client.espelhar_trocas_como_os(db)
    assert (r["os_oleo_criadas"], r["sem_veiculo"]) == (2, 1)
    r = await oleo_client.espelhar_trocas_como_os(db)
    assert (r["os_oleo_criadas"], r["os_oleo_atualizadas"], r["os_oleo_removidas"]) == (0, 0, 0)
    a, b = await _os(db)
    assert (a.status, a.tipo_os, a.categoria, a.valor_total) == ("encerrada", "troca_oleo", "Troca de óleo", 45)
    assert a.data_abertura.date().isoformat() == "2026-12-18" and a.oficina_id
    assert b.valor_total == 0 and b.origem_dados["sem_valor"] is True


async def test_corrige_valor_e_placa_e_remove_apagada(db, cena, admin_user):
    cena += [troca(1, valor=None), troca(2)]
    await oleo_client.espelhar_trocas_como_os(db)
    cena[:] = [troca(1, valor=60, vid="def")]
    r = await oleo_client.espelhar_trocas_como_os(db)
    assert (r["os_oleo_atualizadas"], r["os_oleo_removidas"]) == (1, 1)
    a, b = await _os(db)
    assert (a.valor_total, a.veiculo_id, a.filial_id) == (60, 2, 2) and b.deleted_at is not None
    d = await ordem_servico.get_os(a.id, user=admin_user, db=db)
    assert d.itens[0].subtotal == 60
    assert [x.operacao for x in (await db.execute(select(AuditoriaOs))).scalars()].count("removida-via-troca-oleo") == 1


async def test_origem_fora_do_ar_ou_estranha_nao_apaga(db, cena):
    cena += [troca(i) for i in range(1, 9)]
    await oleo_client.espelhar_trocas_como_os(db)
    cena.clear()
    await oleo_client.espelhar_trocas_como_os(db)
    cena += [troca(1)]
    r = await oleo_client.espelhar_trocas_como_os(db)
    assert r["os_oleo_removidas"] == 0 and all(o.deleted_at is None for o in await _os(db))


async def test_excluida_a_mao_nao_volta(db, cena):
    from datetime import datetime
    cena += [troca(1)]
    await oleo_client.espelhar_trocas_como_os(db)
    (await _os(db))[0].deleted_at = datetime.utcnow()
    await db.commit()
    assert (await oleo_client.espelhar_trocas_como_os(db))["os_oleo_criadas"] == 0
    assert len(await _os(db)) == 1


async def test_filtro_sem_oleo_e_custo_separado(db, cena, admin_user):
    from datetime import date
    hoje = date.today().isoformat()
    cena += [troca(1, dia=hoje, valor=45)]
    await oleo_client.espelhar_trocas_como_os(db)
    kw = dict(filial_id=None, status=None, tipo=None, categoria=None, veiculo_id=None, oficina_id=None,
              q=None, limit=20, offset=0, user=admin_user, db=db)
    assert (await ordem_servico.list_os(sem_oleo=False, **kw)).total == 1
    assert (await ordem_servico.list_os(sem_oleo=True, **kw)).total == 0
    t = await timeline.get_timeline(1, user=admin_user, db=db)
    assert (t.custo_12m, t.custo_oleo_12m, t.total_os) == (0, 45, 0) and not t.warnings
    assert [i.tipo for i in t.items] == ["troca_oleo"]
    sem, so = dashboard._escopo(admin_user, None), dashboard._escopo(admin_user, None, oleo=True)
    assert await dashboard._soma(db, sem) == 0 and await dashboard._soma(db, so) == Decimal("45")
