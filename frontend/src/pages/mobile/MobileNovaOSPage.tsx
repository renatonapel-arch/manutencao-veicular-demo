import { nomeFilial } from '../../filiais'
import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { api } from '../../api/client'
import { CATEGORIAS } from '../../categorias'
import { itensDe, lerPreenchida } from '../../preenchida'

function uuid4(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.random() * 16 | 0
    const v = c === 'x' ? r : (r & 0x3) | 0x8
    return v.toString(16)
  })
}

/**
 * Nova OS (mobile) — só a etapa de quem RELATA o problema. Escolher
 * oficina e lançar itens é do gestor, na tela de Detalhe — separado a
 * pedido do Hudson (#0145): a tela antiga misturava tudo num fluxo
 * corrido de 4 passos que não salvava nada até o fim.
 */
export default function MobileNovaOSPage() {
  const nav = useNavigate()
  const qc = useQueryClient()
  const [veiculoId, setVeiculoId] = useState<number | ''>('')
  const [tipoOs, setTipoOs] = useState<'corretiva_manual' | 'preventiva_automatica'>('corretiva_manual')
  const [categoria, setCategoria] = useState('')
  const [pre] = useState(() => lerPreenchida(window.location.search))
  const [descricao, setDescricao] = useState(pre?.descricao || '')
  const [km, setKm] = useState<number>(0)
  const [erro, setErro] = useState('')

  const { data: veiculos } = useQuery({
    queryKey: ['m-veiculos-form'],
    queryFn: () => api.get('/veiculos').then(r => r.data),
  })

  const veiculoSel = (veiculos || []).find((v: any) => v.id === veiculoId)

  const onSelectVeiculo = (id: number) => {
    setVeiculoId(id)
    const v = (veiculos || []).find((x: any) => x.id === id)
    if (v && km === 0) setKm(v.km_atual || 0)
  }

  // Veio das Pendências SIGE: escolhe o veículo sozinho quando a lista chega
  useEffect(() => {
    const v = pre && !veiculoId && (veiculos || []).find((x: any) => x.placa === pre.placa)
    if (v) onSelectVeiculo(v.id)
  }, [veiculos])

  const createMut = useMutation({
    mutationFn: async () => {
      const request_id = uuid4()
      const criada = await api.post('/ordem-servico', {
        request_id,
        veiculo_id: Number(veiculoId),
        tipo_os: tipoOs,
        categoria,
        km_veiculo: Number(km),
        descricao_problema: descricao || null,
        itens: itensDe(pre),
      }, { headers: { 'Idempotency-Key': request_id } }).then(r => r.data)
      // Já abre em seguida — vira aviso pro gestor (WhatsApp) em vez de
      // ficar parada sem ninguém saber.
      return api.post(`/ordem-servico/${criada.id}/abrir`).then(r => r.data)
    },
    onSuccess: (data) => {
      qc.invalidateQueries()
      nav(`/os/${data.id}`)
    },
    onError: (e: any) => setErro(e.response?.data?.detail || 'Erro ao abrir OS'),
  })

  const podeSalvar = !!veiculoId && km > 0 && !!descricao && !!categoria

  return (
    <section className="flex flex-col h-full">
      <div className="flex-1 overflow-y-auto px-3 py-4 space-y-3">
        {pre && (
          <div className="border border-nv-primary bg-nv-surface-2 rounded p-3 text-sm">
            Pagamento do SIGE: <b>{pre.valorTexto}</b>. Este valor já entra na OS. Confira o veículo e escolha a categoria.
          </div>
        )}
        <div className="text-[11px] uppercase tracking-wider text-nv-soft font-medium">Veículo</div>
        <select
          value={veiculoId}
          onChange={(e) => onSelectVeiculo(Number(e.target.value))}
          className="w-full px-3 py-3 border border-nv-border rounded-lg bg-nv-surface"
          style={{ minHeight: 48 }}
        >
          <option value="">— escolha o veículo —</option>
          {(veiculos || []).map((v: any) => (
            <option key={v.id} value={v.id}>{v.placa} · {v.modelo}</option>
          ))}
        </select>
        {veiculoSel && (
          <div className="bg-nv-surface-2 border border-nv-primary rounded-lg p-3 text-sm">
            <div className="text-[10px] uppercase text-nv-primary">KM atual (Patrimonial)</div>
            <div className="font-mono text-lg">{veiculoSel.km_atual.toLocaleString('pt-BR')}</div>
            <div className="text-[10px] uppercase text-nv-primary mt-2">Filial</div>
            <div>{nomeFilial(veiculoSel.filial_id)}</div>
          </div>
        )}
        <div>
          <label className="text-[11px] text-nv-soft block mb-1">KM lido agora *</label>
          <input
            type="number"
            value={km}
            onChange={(e) => setKm(Number(e.target.value))}
            className="w-full px-3 py-3 border-2 border-nv-warn rounded-lg font-mono text-lg bg-nv-warn-bg"
            style={{ minHeight: 48 }}
          />
        </div>
        <div>
          <label className="text-[11px] text-nv-soft block mb-1">Motivo</label>
          <textarea
            value={descricao}
            onChange={(e) => setDescricao(e.target.value)}
            placeholder="Ex: vazamento de óleo no motor"
            className="w-full px-3 py-2 border border-nv-border rounded-lg h-24 text-sm"
          />
        </div>
        <div>
          <label className="text-[11px] text-nv-soft block mb-1">Categoria do serviço *</label>
          <div className="flex flex-wrap gap-1.5">
            {CATEGORIAS.map(c => (
              <button key={c} type="button" onClick={() => setCategoria(c)}
                      className={`px-3 py-2 rounded-full text-[13px] border ${categoria === c ? 'bg-nv-primary text-nv-bg border-nv-primary' : 'bg-nv-surface border-nv-border-strong text-nv-soft'}`}>
                {c}
              </button>
            ))}
          </div>
        </div>
        <div className="flex gap-2">
          <button onClick={() => setTipoOs('corretiva_manual')} className={`flex-1 py-3 rounded-lg border-2 font-medium ${tipoOs === 'corretiva_manual' ? 'border-nv-danger bg-nv-danger-bg text-nv-danger-text' : 'border-nv-border-strong text-nv-soft'}`} style={{ minHeight: 48 }}>
            Corretiva
          </button>
          <button onClick={() => setTipoOs('preventiva_automatica')} className={`flex-1 py-3 rounded-lg border-2 font-medium ${tipoOs === 'preventiva_automatica' ? 'border-nv-success bg-nv-success-bg text-nv-success' : 'border-nv-border-strong text-nv-soft'}`} style={{ minHeight: 48 }}>
            Preventiva
          </button>
        </div>

        {erro && <div className="bg-nv-danger-bg border border-nv-danger text-nv-danger-text rounded p-2 text-sm">{erro}</div>}

        <div className="text-[11px] text-nv-soft text-center pt-1">
          Ao abrir, o responsável da filial recebe um aviso e cuida da oficina e do orçamento.
        </div>
      </div>

      <div className="bg-nv-surface border-t border-nv-border p-3 sticky bottom-16 z-10" style={{ marginBottom: 'env(safe-area-inset-bottom)' }}>
        <button
          onClick={() => createMut.mutate()}
          disabled={!podeSalvar || createMut.isPending}
          className={`w-full rounded-lg font-semibold py-3 ${podeSalvar && !createMut.isPending ? 'bg-nv-success text-nv-bg' : 'bg-nv-surface-2 text-nv-soft'}`}
          style={{ minHeight: 48 }}
        >
          {createMut.isPending ? 'Abrindo...' : 'Abrir Ordem de Serviço'}
        </button>
      </div>
    </section>
  )
}
