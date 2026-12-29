import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useParams } from 'react-router-dom'
import { api } from '../../api/client'
import { useAuth } from '../../auth/AuthContext'
import { fmtBRL, fmtDataHora, FilialChip, StatusBadge, TipoBadge } from '../../components/Badges'
import AnexoViewer, { AnexoVisual, nfMaisRecente } from '../../components/AnexoViewer'
import { ehOleo, OrigemCaixaCard, OrigemChip, OrigemOleoCard } from '../../components/OrigemCaixa'
import ServicoAnterior from '../../components/ServicoAnterior'
import { useExcluirAnexo } from '../../components/ExcluirAnexo'

/**
 * Detalhe mobile — mostra a OS e os botões da PRÓXIMA transição válida.
 * Cada transição = POST /ordem-servico/{id}/{acao} (não PATCH).
 *
 * #0150: faltava aqui (só existia no desktop) — ver foto anexada de
 * verdade, escolher/trocar oficina, e lançar itens/valores. Sem isso o
 * Hudson não conseguia negociar OS pelo celular.
 */

const PROX_ACOES: Record<string, { acao: string; label: string; cor: string }> = {
  rascunho:              { acao: 'abrir',              label: 'Enviar OS',              cor: 'bg-nv-primary text-nv-bg' },
  aberta:                { acao: 'triagem',            label: 'Iniciar triagem',        cor: 'bg-nv-primary text-nv-bg' },
  em_triagem:            { acao: 'enviar-orcamento',   label: 'Pedir orçamento',        cor: 'bg-nv-primary text-nv-bg' },
  aguardando_orcamento:  { acao: 'submeter-orcamento', label: 'Submeter orçamento',     cor: 'bg-nv-primary text-nv-bg' },
  aguardando_aprovacao:  { acao: 'aprovar',            label: 'Aprovar orçamento',      cor: 'bg-nv-success text-nv-bg' },
  em_execucao:           { acao: 'encerrar',           label: 'Encerrar OS',            cor: 'bg-nv-success text-nv-bg' },
  aguardando_peca:       { acao: 'retomar-execucao',   label: 'Peça chegou · retomar',  cor: 'bg-nv-primary text-nv-bg' },
}

const NOVO_ITEM_VAZIO = { tipo_item: 'peca', descricao: '', quantidade: 1, valor_unitario: 0 }

const MOTIVO_TITULO: Record<string, string> = {
  cancelar: 'Cancelar OS',
  'encerrar-garantia': 'Encerrar em garantia',
}

export default function MobileDetalheOSPage() {
  const { id } = useParams()
  const qc = useQueryClient()
  const { user } = useAuth()
  const [novoItem, setNovoItem] = useState<any>(NOVO_ITEM_VAZIO)
  const [mostrarForm, setMostrarForm] = useState(false)
  const [motivoModal, setMotivoModal] = useState<string | null>(null)  // ação aguardando motivo
  const [motivoText, setMotivoText] = useState('')
  const NOVA_OFICINA_VAZIA = { nome: '', cidade: '', uf: '', telefone: '' }
  const [novaOficina, setNovaOficina] = useState<typeof NOVA_OFICINA_VAZIA | null>(null)
  const [anexoAberto, setAnexoAberto] = useState<AnexoVisual | null>(null)  // foto/NF aberta na própria tela
  const excluir = useExcluirAnexo(id)  // foto/NF anexada por engano (#0269)

  const { data: os, isLoading } = useQuery({
    queryKey: ['os', id],
    queryFn: () => api.get(`/ordem-servico/${id}`).then(r => r.data),
  })

  const { data: oficinas } = useQuery({
    queryKey: ['oficinas-form'],
    queryFn: () => api.get('/oficinas').then(r => r.data),
  })

  const transicionar = useMutation({
    mutationFn: ({ acao, motivo }: { acao: string; motivo?: string }) => {
      const qs = motivo ? `?motivo=${encodeURIComponent(motivo)}` : ''
      return api.post(`/ordem-servico/${id}/${acao}${qs}`).then(r => r.data)
    },
    onSuccess: () => {
      qc.invalidateQueries()
      setMotivoModal(null)
      setMotivoText('')
    },
    onError: (e: any) => alert(e.response?.data?.detail || 'Erro na transição'),
  })

  // Motivo obrigatório é coletado num modal NA PRÓPRIA tela — window.prompt()
  // é bloqueado pelo navegador dentro do iframe cross-origin do Clavis (o botão
  // "não fazia nada" — #0169). Idem alert(): erro some, por isso mostro inline.
  const executarTransicao = (acao: string, precisaMotivo?: boolean) => {
    if (precisaMotivo) {
      setMotivoText('')
      setMotivoModal(acao)
      return
    }
    transicionar.mutate({ acao })
  }

  const patchMut = useMutation({
    mutationFn: (payload: any) => api.patch(`/ordem-servico/${id}`, payload).then(r => r.data),
    onSuccess: () => qc.invalidateQueries(),
    onError: (e: any) => alert(e.response?.data?.detail || 'Erro ao atualizar'),
  })

  // Cadastrar oficina nova na hora (ex: borracharia) e já vincular à OS — #0210.
  const criarOficinaMut = useMutation({
    mutationFn: (p: typeof NOVA_OFICINA_VAZIA) => api.post('/oficinas', {
      nome: p.nome.trim(),
      cidade: p.cidade.trim() || null,
      uf: p.uf.trim().toUpperCase() || null,
      telefone: p.telefone.trim() || null,
    }).then(r => r.data),
    onSuccess: (nova: any) => {
      qc.invalidateQueries({ queryKey: ['oficinas-form'] })
      patchMut.mutate({ oficina_id: nova.id })
      setNovaOficina(null)
    },
  })

  const addItemMut = useMutation({
    mutationFn: (item: any) => api.post(`/ordem-servico/${id}/itens`, item).then(r => r.data),
    onSuccess: () => {
      qc.invalidateQueries()
      setNovoItem(NOVO_ITEM_VAZIO)
      setMostrarForm(false)
    },
    onError: (e: any) => alert(e.response?.data?.detail || 'Erro ao adicionar item'),
  })

  const delItemMut = useMutation({
    mutationFn: (itemId: number) => api.delete(`/ordem-servico/${id}/itens/${itemId}`).then(r => r.data),
    onSuccess: () => qc.invalidateQueries(),
    onError: (e: any) => alert(e.response?.data?.detail || 'Erro ao remover item'),
  })

  const upload = useMutation({
    mutationFn: ({ tipo, file, substituir }: { tipo: string; file: File; substituir?: boolean }) => {
      const f = new FormData()
      f.append('tipo', tipo)
      f.append('arquivo', file)
      if (substituir) f.append('substituir_nf', 'true')  // a NF anterior sai (#0269)
      return api.post(`/upload/os/${id}/anexos`, f, {
        headers: { 'Content-Type': 'multipart/form-data' },
      }).then(r => r.data)
    },
    onSuccess: () => qc.invalidateQueries(),
    onError: (e: any) => alert(e.response?.data?.detail || 'Erro upload'),
  })

  if (isLoading || !os) return <div className="p-6 text-nv-soft text-center">Carregando OS…</div>

  const temNF   = (os.anexos || []).some((a: any) => a.tipo === 'nf')
  const temFoto = (os.anexos || []).some((a: any) => a.tipo?.startsWith('foto'))
  const podeAcao = PROX_ACOES[os.status]
  const podeNegociar = !['encerrada', 'cancelada'].includes(os.status)
  const podeAdicionarItem = novoItem.descricao && novoItem.valor_unitario > 0

  // Regras de bloqueio: encerrar precisa foto + NF; abrir precisa nada
  const bloqueado = (() => {
    if (os.status === 'em_execucao' && (!temNF || !temFoto)) return 'Anexe foto e NF antes de encerrar.'
    return null
  })()

  return (
    <section className="px-3 py-3 space-y-3">
      {/* Header */}
      <div className="bg-nv-surface border border-nv-border rounded-lg p-3">
        <div className="flex items-center gap-2 flex-wrap mb-2">
          <span className="font-mono text-lg font-semibold text-nv-primary">OS #{os.id}</span>
          <StatusBadge status={os.status} />
          <TipoBadge tipo={os.tipo_os} />
          <OrigemChip os={os} />
        </div>
        <div className="font-mono text-base font-medium">
          {os.veiculo?.placa} · {os.veiculo?.modelo}
        </div>
        <div className="text-xs text-nv-soft mt-1 flex items-center gap-2 flex-wrap">
          <FilialChip filialId={os.filial_id} />
          <span>KM {os.km_veiculo?.toLocaleString('pt-BR')}</span>
          <span>· {fmtDataHora(os.data_abertura)}</span>
        </div>
      </div>

      {/* Origem — compra do Caixa Interno que virou OS (#0233); só aparece nessas OS */}
      <OrigemCaixaCard os={os} podeConferir={['admin', 'aprovador'].includes(user?.role || '')}
                       conferindo={transicionar.isPending} onConferir={() => executarTransicao('conferir')} />

      <OrigemOleoCard os={os} />

      {/* Descrição */}
      {os.descricao_problema && (
        <div className="bg-nv-surface border border-nv-border rounded-lg p-3">
          <div className="text-[10px] uppercase tracking-wider text-nv-soft mb-1">Problema</div>
          <div className="text-[13px]">{os.descricao_problema}</div>
        </div>
      )}

      <ServicoAnterior os={os} mobile />

      {/* Oficina — editável enquanto a OS não fechou (negociação do gestor) */}
      <div className="bg-nv-surface border border-nv-border rounded-lg p-3">
        <div className="text-[10px] uppercase tracking-wider text-nv-soft mb-1">Oficina</div>
        {podeNegociar ? (
          <>
            <select
              value={os.oficina_id || ''}
              onChange={(e) => patchMut.mutate({ oficina_id: e.target.value ? Number(e.target.value) : null })}
              className="w-full px-3 py-2.5 border border-nv-border rounded-lg bg-nv-surface text-sm"
              disabled={patchMut.isPending}
            >
              <option value="">— escolher oficina —</option>
              {(oficinas || []).map((o: any) => (
                <option key={o.id} value={o.id}>{o.nome} ({o.cidade}/{o.uf})</option>
              ))}
            </select>

            {/* Cadastrar oficina nova na hora (#0210) — só admin (bate com o backend) */}
            {user?.role === 'admin' && (novaOficina === null ? (
              <button onClick={() => setNovaOficina(NOVA_OFICINA_VAZIA)}
                      className="mt-2 text-[13px] text-nv-primary">
                + Cadastrar oficina nova
              </button>
            ) : (
              <div className="mt-3 pt-3 border-t border-nv-border space-y-2">
                <div className="text-[11px] text-nv-soft">Nova oficina (ex: borracharia)</div>
                <input autoFocus placeholder="Nome *" value={novaOficina.nome}
                       onChange={(e) => setNovaOficina({ ...novaOficina, nome: e.target.value })}
                       className="w-full px-3 py-2 border border-nv-border rounded-lg text-sm" />
                <div className="flex gap-2">
                  <input placeholder="Cidade" value={novaOficina.cidade}
                         onChange={(e) => setNovaOficina({ ...novaOficina, cidade: e.target.value })}
                         className="flex-1 px-3 py-2 border border-nv-border rounded-lg text-sm" />
                  <input placeholder="UF" maxLength={2} value={novaOficina.uf}
                         onChange={(e) => setNovaOficina({ ...novaOficina, uf: e.target.value })}
                         className="w-16 px-2 py-2 border border-nv-border rounded-lg text-sm uppercase" />
                </div>
                <input placeholder="Telefone" value={novaOficina.telefone}
                       onChange={(e) => setNovaOficina({ ...novaOficina, telefone: e.target.value })}
                       className="w-full px-3 py-2 border border-nv-border rounded-lg text-sm" />
                {criarOficinaMut.isError && (
                  <div className="text-xs text-nv-danger-text bg-nv-danger-bg border border-nv-danger rounded-lg px-3 py-2">
                    {(criarOficinaMut.error as any)?.response?.data?.detail || 'Erro ao cadastrar. Tente de novo.'}
                  </div>
                )}
                <div className="flex gap-2">
                  <button onClick={() => setNovaOficina(null)} disabled={criarOficinaMut.isPending}
                          className="flex-1 border border-nv-border rounded-lg py-2 text-sm text-nv-soft">Cancelar</button>
                  <button onClick={() => criarOficinaMut.mutate(novaOficina)}
                          disabled={!novaOficina.nome.trim() || criarOficinaMut.isPending}
                          className={`flex-1 rounded-lg py-2 text-sm font-medium ${novaOficina.nome.trim() && !criarOficinaMut.isPending ? 'bg-nv-primary text-nv-bg' : 'bg-nv-surface-2 text-nv-soft'}`}>
                    {criarOficinaMut.isPending ? 'Salvando…' : 'Salvar e selecionar'}
                  </button>
                </div>
              </div>
            ))}
          </>
        ) : (
          <div className="font-medium">{os.oficina?.nome || '—'}</div>
        )}
      </div>

      {/* Itens */}
      <div className="bg-nv-surface border border-nv-border rounded-lg overflow-hidden">
        <div className="px-3 py-2 border-b border-nv-border bg-nv-surface-2 text-[10px] uppercase tracking-wider text-nv-soft">
          Itens · {(os.itens || []).length}
        </div>
        {(os.itens || []).map((it: any) => (
          <div key={it.id} className="px-3 py-2 border-b border-nv-border last:border-b-0 flex justify-between items-start gap-2">
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="pill pill-sky">{it.tipo_item}</span>
              </div>
              <div className="text-sm mt-0.5">{it.descricao}</div>
            </div>
            <div className="text-right flex-shrink-0 flex items-start gap-2">
              <div>
                <div className="text-[10px] text-nv-soft font-mono">{Number(it.quantidade)}×</div>
                <div className="font-mono font-medium num">{fmtBRL(it.subtotal)}</div>
              </div>
              {podeNegociar && (
                <button
                  onClick={() => delItemMut.mutate(it.id)}
                  disabled={delItemMut.isPending}
                  className="text-nv-danger-text text-xs px-1"
                >
                  ✕
                </button>
              )}
            </div>
          </div>
        ))}
        <div className="px-3 py-2 bg-nv-surface-2 flex justify-between items-center font-semibold border-t border-nv-border">
          <span className="text-xs uppercase text-nv-soft">Total</span>
          <span className="font-mono text-base text-nv-primary num">{fmtBRL(os.valor_total)}</span>
        </div>

        {podeNegociar && (
          <div className="p-3 border-t border-nv-border">
            {!mostrarForm ? (
              <button
                onClick={() => setMostrarForm(true)}
                className="w-full border-2 border-dashed border-nv-border rounded-lg py-2.5 text-sm font-medium text-nv-primary active:bg-nv-surface-2"
              >
                + Adicionar item
              </button>
            ) : (
              <div className="space-y-2">
                <div className="flex gap-2">
                  <select
                    value={novoItem.tipo_item}
                    onChange={(e) => setNovoItem({ ...novoItem, tipo_item: e.target.value })}
                    className="px-2 py-2 border border-nv-border rounded-lg bg-nv-surface text-xs"
                  >
                    <option value="peca">Peça</option>
                    <option value="servico">Serviço</option>
                    <option value="ajuste">Ajuste</option>
                  </select>
                  <input
                    type="text"
                    placeholder="Descrição"
                    value={novoItem.descricao}
                    onChange={(e) => setNovoItem({ ...novoItem, descricao: e.target.value })}
                    className="flex-1 px-3 py-2 border border-nv-border rounded-lg text-sm"
                  />
                </div>
                <div className="flex gap-2">
                  <input
                    type="number"
                    placeholder="Qtd"
                    value={novoItem.quantidade}
                    onChange={(e) => setNovoItem({ ...novoItem, quantidade: Number(e.target.value) })}
                    className="w-20 px-2 py-2 border border-nv-border rounded-lg font-mono text-right text-sm"
                    step="0.01"
                  />
                  <input
                    type="number"
                    placeholder="Valor unit."
                    value={novoItem.valor_unitario}
                    onChange={(e) => setNovoItem({ ...novoItem, valor_unitario: Number(e.target.value) })}
                    className="flex-1 px-2 py-2 border border-nv-border rounded-lg font-mono text-right text-sm"
                    step="0.01"
                  />
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={() => setMostrarForm(false)}
                    className="flex-1 border border-nv-border rounded-lg py-2 text-sm text-nv-soft"
                  >
                    Cancelar
                  </button>
                  <button
                    onClick={() => addItemMut.mutate(novoItem)}
                    disabled={!podeAdicionarItem || addItemMut.isPending}
                    className={`flex-1 rounded-lg py-2 text-sm font-medium ${podeAdicionarItem && !addItemMut.isPending ? 'bg-nv-primary text-nv-bg' : 'bg-nv-surface-2 text-nv-soft'}`}
                  >
                    {addItemMut.isPending ? 'Salvando…' : 'Adicionar'}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Anexos — sempre disponíveis após a criação */}
      <div className={`bg-nv-surface border border-nv-border rounded-lg p-3 ${ehOleo(os) ? 'hidden' : ''}`}>
        <div className="text-[10px] uppercase tracking-wider text-nv-soft mb-2">Anexos</div>

        {/* Fotos */}
        <div className="mb-3">
          <div className="text-xs font-medium mb-1.5">
            Fotos <span className={temFoto ? 'text-nv-success' : 'text-nv-soft'}>
              ({(os.anexos || []).filter((a: any) => a.tipo?.startsWith('foto')).length})
            </span>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {(os.anexos || []).filter((a: any) => a.tipo?.startsWith('foto')).map((a: any) => (
              <div key={a.id} className="relative">
                <button type="button" onClick={() => setAnexoAberto(a)}
                   className="aspect-square w-full rounded-lg overflow-hidden block border border-nv-border">
                  <img src={a.arquivo_url} alt="Foto anexada" className="w-full h-full object-cover" />
                </button>
                {podeNegociar && (
                  <button type="button" onClick={() => excluir.pedir(a)} aria-label="Excluir foto"
                          className="absolute top-1 right-1 w-8 h-8 rounded-full bg-[rgba(2,15,26,.75)] text-white text-sm leading-none">✕</button>
                )}
              </div>
            ))}
            <label className="aspect-square border-2 border-dashed border-nv-border rounded-lg flex flex-col items-center justify-center text-nv-soft text-[11px] active:bg-nv-surface-2 cursor-pointer" style={{ minHeight: 80 }}>
              <span className="font-semibold text-sm text-nv-primary">+ Câmera</span>
              <input
                type="file" accept="image/*" capture="environment"
                className="hidden"
                onChange={(e) => { const f = e.target.files?.[0]; if (f) upload.mutate({ tipo: 'foto_problema', file: f }) }}
              />
            </label>
          </div>
        </div>

        {/* NF */}
        <div>
          <div className={`text-xs font-medium mb-1.5 ${temNF ? 'text-nv-success' : 'text-nv-soft'}`}>
            NF {temNF ? '· anexada' : '· obrigatória pra encerrar'}
          </div>
          {temNF && (
            <button
              type="button"
              onClick={() => setAnexoAberto(nfMaisRecente(os.anexos) ?? null)}
              className="block w-full border-2 rounded-lg py-4 flex flex-col items-center mb-1.5 border-nv-success bg-nv-success-bg active:bg-nv-success-bg"
            >
              <span className="font-medium text-sm text-nv-ink">Ver NF anexada</span>
            </button>
          )}
          {temNF && podeNegociar && (
            <button type="button" onClick={() => { const nf = nfMaisRecente(os.anexos); if (nf) excluir.pedir(nf) }}
                    className="w-full py-2 text-xs text-nv-danger-text mb-1.5">Excluir NF</button>
          )}
          <label className={`block w-full border-2 border-dashed rounded-lg ${temNF ? 'py-2' : 'py-5'} flex flex-col items-center cursor-pointer active:bg-nv-surface-2 border-nv-border`}>
            <span className={`font-medium text-nv-primary ${temNF ? 'text-xs' : 'text-sm'}`}>{temNF ? 'Substituir NF' : '+ Anexar NF'}</span>
            {!temNF && <span className="text-[10px] text-nv-soft">PDF · JPG · ≤20MB</span>}
            <input
              type="file" accept="image/*,application/pdf"
              className="hidden"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) upload.mutate({ tipo: 'nf', file: f, substituir: temNF }) }}
            />
          </label>
        </div>

        {upload.isPending && <div className="text-xs text-nv-warn mt-2 text-center">Enviando…</div>}
      </div>

      {/* Ação principal (só se houver próxima transição válida) */}
      {podeAcao && (
        <div className="pb-2 space-y-2">
          {bloqueado && (
            <div className="text-xs text-nv-danger-text bg-nv-danger-bg border border-nv-danger rounded-lg px-3 py-2 text-center">
              {bloqueado}
            </div>
          )}
          <button
            onClick={() => executarTransicao(podeAcao.acao)}
            disabled={transicionar.isPending || !!bloqueado}
            className={`w-full py-3 rounded-lg font-semibold active:opacity-90 disabled:bg-nv-surface-2 disabled:text-nv-soft ${podeAcao.cor}`}
            style={{ minHeight: 48 }}
          >
            {transicionar.isPending ? 'Enviando…' : podeAcao.label}
          </button>
        </div>
      )}

      {/* Encerrar em garantia (gestor) — fecha sem custo/NF/foto (#0177) */}
      {['admin', 'aprovador'].includes(user?.role || '') && !['encerrada', 'cancelada'].includes(os.status) && (
        <div className="pb-2">
          <button
            onClick={() => executarTransicao('encerrar-garantia', true)}
            disabled={transicionar.isPending}
            className="w-full py-3 rounded-lg font-semibold text-nv-primary bg-nv-surface border border-nv-border active:opacity-90 disabled:bg-nv-surface-2 disabled:text-nv-soft"
            style={{ minHeight: 48 }}
          >
            Encerrar em garantia
          </button>
        </div>
      )}

      {/* Cancelar/negar OS — mesma ação do desktop, precisa motivo (#0160) */}
      {!['encerrada', 'cancelada'].includes(os.status) && (
        <div className="pb-4">
          <button
            onClick={() => executarTransicao('cancelar', true)}
            disabled={transicionar.isPending}
            className="w-full py-3 rounded-lg font-semibold text-nv-danger-text bg-nv-danger-bg border border-nv-danger active:bg-nv-danger-bg disabled:bg-nv-surface-2 disabled:text-nv-soft disabled:border-nv-border-strong"
            style={{ minHeight: 48 }}
          >
            Cancelar OS
          </button>
        </div>
      )}

      {/* Modal de motivo (na própria tela — prompt() não funciona no iframe) */}
      {motivoModal && (
        <div
          className="fixed inset-0 z-50 bg-[rgba(2,15,26,.7)] flex items-end sm:items-center justify-center p-3"
          onClick={() => !transicionar.isPending && setMotivoModal(null)}
        >
          <div
            className="bg-nv-surface rounded-xl w-full max-w-md p-4 space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="font-semibold text-nv-ink">{MOTIVO_TITULO[motivoModal] || 'Motivo'} · OS #{os.id}</div>
            <div className="text-[13px] text-nv-soft">
              {motivoModal === 'encerrar-garantia'
                ? 'Fecha sem custo/NF/foto. Informe o motivo (obrigatório):'
                : 'Informe o motivo (obrigatório):'}
            </div>
            <textarea
              autoFocus
              value={motivoText}
              onChange={(e) => setMotivoText(e.target.value)}
              rows={3}
              placeholder="Ex.: troca da junta do motor em garantia…"
              className="w-full px-3 py-2 border border-nv-border rounded-lg text-sm"
            />
            {transicionar.isError && (
              <div className="text-xs text-nv-danger-text bg-nv-danger-bg border border-nv-danger rounded-lg px-3 py-2">
                {(transicionar.error as any)?.response?.data?.detail || 'Erro. Tente de novo.'}
              </div>
            )}
            <div className="flex gap-2 pt-1">
              <button
                onClick={() => setMotivoModal(null)}
                disabled={transicionar.isPending}
                className="flex-1 border border-nv-border rounded-lg py-2.5 text-sm text-nv-soft"
              >
                Voltar
              </button>
              <button
                onClick={() => transicionar.mutate({ acao: motivoModal, motivo: motivoText.trim() })}
                disabled={!motivoText.trim() || transicionar.isPending}
                className={`flex-1 rounded-lg py-2.5 text-sm font-semibold ${motivoText.trim() && !transicionar.isPending ? (motivoModal === 'encerrar-garantia' ? 'bg-nv-primary text-nv-bg' : 'bg-nv-danger text-nv-bg') : 'bg-nv-surface-2 text-nv-soft'}`}
              >
                {transicionar.isPending ? 'Enviando…' : 'Confirmar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {excluir.modal}
      <AnexoViewer anexo={anexoAberto} onClose={() => setAnexoAberto(null)} />
    </section>
  )
}
