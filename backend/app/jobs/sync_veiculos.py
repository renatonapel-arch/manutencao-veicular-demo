"""APScheduler: sync automático de veículos (Frota/Patrimônio → Manutenção).

#0164: veículo novo (UCQ5D37) comprado pela Napel não aparecia no dropdown
de Nova OS. Causa raiz: o sync real (patrimonial_client.sync_veiculos) já
existia e funciona — mas só era chamado pelo botão manual admin
POST /admin/sync-frota. Sem alguém lembrar de clicar, veículo novo nunca
entrava. Este job substitui o mock anterior e roda sozinho de hora em hora,
chamando exatamente a mesma função do botão admin.

#0220: o job usava o engine global via asyncio.run() numa thread — vazava 1
conexão a cada 2 execuções e o Postgres estourou. Agora roda via
run_async_job (engine descartável por execução).
"""
import logging
import os

from ..database import run_async_job
from ..integrations.oleo_client import espelhar_trocas_como_os
from ..integrations.patrimonial_client import sync_veiculos

log = logging.getLogger("manutencao.scheduler")


def sync_veiculos_job() -> None:
    """Job de hora em hora — mesmo sync_veiculos() do botão admin/sync-frota."""
    try:
        result = run_async_job(sync_veiculos)
        log.info("Sync Frota automático: %s", result)
    except Exception as e:
        log.warning("Sync Frota automático falhou (tenta de novo na próxima hora): %s", e)


def espelhar_oleo_job() -> None:
    """Troca de óleo registrada no módulo dela vira OS aqui, sem ninguém clicar.

    Antes só rodava pelo botão do admin e parou em 30/06/2026. Não mexe no km dos
    veículos (isso segue no botão): km novo dispararia preventiva sozinho.
    """
    try:
        run_async_job(espelhar_trocas_como_os)
    except Exception as e:
        log.warning("Espelho do óleo falhou (tenta de novo na próxima hora): %s", e)


def start_scheduler() -> None:
    if os.environ.get("DISABLE_SCHEDULER", "false").lower() in ("1", "true", "yes"):
        log.info("Scheduler de sync (Frota) desligado (DISABLE_SCHEDULER=true)")
        return
    try:
        from apscheduler.schedulers.background import BackgroundScheduler
        from apscheduler.triggers.cron import CronTrigger
    except Exception as e:
        log.warning("APScheduler indisponível: %s", e)
        return

    sched = BackgroundScheduler(timezone="UTC")
    sched.add_job(sync_veiculos_job, trigger=CronTrigger(minute=0), id="sync-frota-veiculos")
    sched.add_job(espelhar_oleo_job, trigger=CronTrigger(minute=7), id="espelho-troca-oleo")
    sched.start()
    log.info("Scheduler iniciado: sync Frota (minuto 0) e trocas de óleo (minuto 7), de hora em hora")
