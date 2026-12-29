import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useParams } from 'react-router-dom'
import { api } from '../api/client'
import { useAuth } from '../auth/AuthContext'
import { fmtBRL, fmtDataHora, FilialChip, StatusBadge, TipoBadge } from '../components/Badges'
import AnexoViewer, { AnexoVisual, nfMaisRecente } from '../components/AnexoViewer'
import { ehOleo, OrigemCaixaCard, OrigemChip, OrigemOleoCard } from '../components/OrigemCaixa'
import { useExcluirAnexo } from '../components/ExcluirAnexo'
import ServicoAnterior from '../components/ServicoAnterior'

// v3: cada transição vira POST /ordem-servico/{id}/{acao} — máquina de 9 estados
const TRANSICOES_ACAO: { de: string; acao: string; label: string; cor: string; precisaMotivo?: boolean }[] = [
  { de: 'rascunho',              acao: 'abrir',                label: 'Abrir OS',            cor: 'btn-outline' },
  { de: 'aberta',                acao: 'triagem',              label: 'Iniciar triagem',     cor: 'btn-outline' },
  { de: 'em_triagem',            acao: 'enviar-orcamento',     label: 'Enviar p/ orçamento', cor: 'btn-outline' },
  { de: 'aguardando_orcamento',  acao: 'submeter-orcamento',   label: 'Submeter orçamento',  cor: 'btn-primary' },
  { de: 'aguardando_aprovacao',  acao: 'aprovar',              label: '✓ Aprovar',           cor: 'btn-ok' },
  { de: 'aguardando_aprovacao',  acao: 'pedir-2o-orcamento',   label: 'Pedir 2º orçamento',  cor: 'btn-outline', precisaMotivo: true },
  { de: 'aguardando_aprovacao',  acao: 'reprovar',             label: '✗ Reprovar',          cor: 'btn-err', precisaMotivo: true },
  { de: 'em_execucao',           acao: 'aguardando-peca',      label: 'Aguardando peça',     cor: 'btn-outline' },
  { de: 'aguardando_peca',       acao: 'retomar-execucao',     label: 'Retomar execução',    cor: 'btn-outline' },
  { de: 'em_execucao',           acao: 'encerrar',             label: '🔒 Encerrar',         cor: 'btn-ok' },
]

const NOVO_ITEM_VAZIO = { tipo_item: 'peca', descricao: '', quantidade: 1, valor_unitario: 0 }

export default function DetalheOSPage() {
  const { id } = useParams()
  const qc = useQueryClient()
  const { user } = useAuth()
  const [modalAlerta, setModalAlerta] = useState(false)
  const [tipoAlerta, setTipoAlerta] = useState('manual')
  const [novoItem, setNovoItem] = useState<any>(NOVO_ITEM_VAZIO)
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

  const patchMut = useMutation({
    mutationFn: (payload: any) => api.patch(`/ordem-servico/${id}`, payload).then(r => r.data),
    onSuccess: () => qc.invalidateQueries(),  // refresca OS + Dashboard + listas + timeline
    onError: (e: any) => alert(e.response?.data?.detail || 'Erro ao atualizar'),
  })

  // Cadastrar oficina nova na hora (ex: borracharia sem cadastro) e já vincular
  // à OS — Hudson #0210. Reusa POST /oficinas que já existia.
  const criarOficinaMut = useMutation({
    mutationFn: (p: typeof NOVA_OFICINA_VAZIA) => api.post('/oficinas', {
      nome: p.nome.trim(),
      cidade: p.cidade.trim() || null,
      uf: p.uf.trim().toUpperCase() || null,
      telefone: p.telefone.trim() || null,
    }).then(r => r.data),
    onSuccess: (nova: any) => {
      qc.invalidateQueries({ queryKey: ['oficinas-form'] })
      patchMut.mutate({ oficina_id: nova.id })  // já seleciona a nova na OS
      setNovaOficina(null)
    },
  })

  // v3: transições viram POST /ordem-servico/{id}/{acao}
  const transicaoMut = useMutation({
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

  // Motivo obrigatório vai num modal NA PRÓPRIA tela — window.prompt() é
  // bloqueado pelo navegador dentro do iframe cross-origin do Clavis, então o
  // botão "não fazia nada" (#0169). Vale p/ cancelar, reprovar e pedir 2º orç.
  const executarTransicao = (acao: string, precisaMotivo?: boolean) => {
    if (precisaMotivo) {
      setMotivoText('')
      setMotivoModal(acao)
      return
    }
    transicaoMut.mutate({ acao })
  }

  const MOTIVO_TITULO: Record<string, string> = {
    cancelar: 'Cancelar OS',
    reprovar: 'Reprovar OS',
    'pedir-2o-orcamento': 'Pedir 2º orçamento',
    'encerrar-garantia': 'Encerrar em garantia (sem custo/NF)',
  }

  const addItemMut = useMutation({
    mutationFn: (item: any) => api.post(`/ordem-servico/${id}/itens`, item).then(r => r.data),
    onSuccess: () => {
      qc.invalidateQueries()
      setNovoItem(NOVO_ITEM_VAZIO)
    },
    onError: (e: any) => alert(e.response?.data?.detail || 'Erro ao adicionar item'),
  })

  const delItemMut = useMutation({
    mutationFn: (itemId: number) => api.delete(`/ordem-servico/${id}/itens/${itemId}`).then(r => r.data),
    onSuccess: () => qc.invalidateQueries(),
    onError: (e: any) => alert(e.response?.data?.detail || 'Erro ao remover item'),
  })

  const uploadMut = useMutation({
    mutationFn: ({ tipo, file, substituir }: { tipo: string, file: File, substituir?: boolean }) => {
      const form = new FormData()
      form.append('tipo', tipo)
      form.append('arquivo', file)
      if (substituir) form.append('substituir_nf', 'true')  // a NF anterior sai (#0269)
      return api.post(`/upload/os/${id}/anexos`, form, {
        headers: { 'Content-Type': 'multipart/form-data' }
      }).then(r => r.data)
    },
    onSuccess: () => qc.invalidateQueries(),
    onError: (e: any) => alert(e.response?.data?.detail || 'Erro no upload'),
  })

  const dispatchMut = useMutation({
    mutationFn: () => api.post('/alertas/dispatch', {
      os_id: Number(id),
      tipo_alerta: tipoAlerta,
      telefone: '+5544999990000',
    }).then(r => r.data),
    onSuccess: (data) => {
      qc.invalidateQueries()
      alert(`Alerta enviado (mock):\n\n${data.mensagem}`)
      setModalAlerta(false)
    },
  })

  if (isLoading || !os) return <div className="text-nv-soft">Carregando OS #{id}…</div>

  const temNF = (os.anexos || []).some((a: any) => a.tipo === 'nf')
  const temFoto = (os.anexos || []).some((a: any) => a.tipo === 'foto_hodometro' || a.tipo === 'foto_problema')
  const podeEncerrar = temNF && temFoto && (os.itens || []).length > 0

  const acoesDisponiveis = TRANSICOES_ACAO.filter(t => t.de === os.status)
  // Negociação (oficina + itens) fica travada depois que a OS fecha o ciclo.
  const podeNegociar = !['encerrada', 'cancelada'].includes(os.status)
  const podeAdicionarItem = novoItem.descricao && novoItem.valor_unitario > 0
  const isGestor = ['admin', 'aprovador'].includes(user?.role || '')

  return (
    <section>
      <div className="flex justify-between items-start mb-3 gap-3">
        <div className="flex items-center gap-3 flex-wrap">
          <Link to="/os" className="text-nv-soft hover:text-nv-primary">← Voltar</Link>
          <div className="text-lg font-semibold font-mono text-nv-primary">OS #{os.id}</div>
          <StatusBadge status={os.status}/>
          <TipoBadge tipo={os.tipo_os}/>
          <OrigemChip os={os}/>
          <span className="text-xs text-nv-soft">Aberta em {fmtDataHora(os.data_abertura)}</span>
        </div>
        <div className="flex gap-2 flex-wrap justify-end">
          <button onClick={() => setModalAlerta(true)} className="btn btn-outline">📲 Alerta WhatsApp</button>
          {acoesDisponiveis.map(a => {
            const disabled = a.acao === 'encerrar' && !podeEncerrar
            return (
              <button
                key={a.acao}
                disabled={disabled || transicaoMut.isPending}
                onClick={() => executarTransicao(a.acao, a.precisaMotivo)}
                className={`btn ${a.cor}`}
                title={disabled ? 'Falta NF/foto anexada' : ''}
              >
                {a.label}
              </button>
            )
          })}
          {isGestor && !['encerrada', 'cancelada'].includes(os.status) && (
            <button
              onClick={() => executarTransicao('encerrar-garantia', true)}
              className="btn btn-outline"
              title="Fecha sem custo/NF/foto — serviço feito em garantia"
            >
              Encerrar em garantia
            </button>
          )}
          {!['encerrada', 'cancelada'].includes(os.status) && (
            <button
              onClick={() => executarTransicao('cancelar', true)}
              className="btn btn-err"
            >
              Cancelar OS
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-3 gap-3">
        <div className="col-span-2 space-y-3">
          {/* Origem — compra do Caixa Interno que virou OS (#0233); só aparece nessas OS */}
          <OrigemCaixaCard os={os} podeConferir={isGestor} conferindo={transicaoMut.isPending}
                           onConferir={() => executarTransicao('conferir')} />

          <OrigemOleoCard os={os} />

          {/* Veículo */}
          <div className="card p-5">
            <div className="kpi-label mb-3">1 · Veículo</div>
            <div className="grid grid-cols-4 gap-3 text-[12px]">
              <div className="col-span-2">
                <label className="text-[11px] text-nv-soft">Veículo</label>
                <div className="px-2 py-1.5 border border-nv-border-strong rounded bg-nv-bg font-mono font-medium">{os.veiculo?.placa} · {os.veiculo?.modelo}</div>
              </div>
              <div>
                <label className="text-[11px] text-nv-soft">Filial</label>
                <div className="px-2 py-1.5 border border-nv-border-strong rounded bg-nv-bg"><FilialChip filialId={os.filial_id}/></div>
              </div>
              <div>
                <label className="text-[11px] text-nv-soft">CRLV</label>
                <div className="px-2 py-1.5 border border-nv-border-strong rounded bg-nv-bg text-nv-success font-mono">
                  {os.veiculo?.vencimento_crlv || '—'} ✓
                </div>
              </div>
              <div>
                <label className="text-[11px] text-nv-soft">KM API</label>
                <div className="px-2 py-1.5 border border-nv-border-strong rounded bg-nv-bg text-nv-soft font-mono">{os.km_api_snapshot?.toLocaleString('pt-BR') || '—'}</div>
              </div>
              <div>
                <label className="text-[11px] text-nv-soft">KM lido</label>
                <div className="px-2 py-1.5 border border-nv-border-strong rounded bg-nv-warn-bg font-mono font-medium">{os.km_veiculo.toLocaleString('pt-BR')}</div>
              </div>
            </div>
          </div>

          {/* Descrição */}
          <div className="card p-5">
            <div className="kpi-label mb-3">2 · Problema reportado</div>
            <div className="text-[13px]">{os.descricao_problema || '—'}</div>
          </div>

          <ServicoAnterior os={os} />

          {/* Oficina — negociação do gestor, separada da abertura (pedido Hudson #0145) */}
          <div className="card p-5">
            <div className="kpi-label mb-3">3 · Oficina</div>
            {podeNegociar ? (
              <>
                <select
                  value={os.oficina_id || ''}
                  onChange={(e) => patchMut.mutate({ oficina_id: e.target.value ? Number(e.target.value) : null })}
                  className="w-full px-2 py-1.5 border border-nv-border-strong rounded bg-nv-surface text-[13px]"
                  disabled={patchMut.isPending}
                >
                  <option value="">— escolher oficina —</option>
                  {(oficinas || []).map((o: any) => (
                    <option key={o.id} value={o.id}>
                      {o.nome} ({o.cidade}/{o.uf}) · ★ {o.avaliacao || '—'}
                    </option>
                  ))}
                </select>

                {/* Cadastrar oficina nova na hora (#0210) — só admin (bate com o backend) */}
                {user?.role === 'admin' && (novaOficina === null ? (
                  <button onClick={() => setNovaOficina(NOVA_OFICINA_VAZIA)}
                          className="mt-2 text-[12px] text-nv-primary hover:underline">
                    + Cadastrar oficina nova
                  </button>
                ) : (
                  <div className="mt-3 border-t border-nv-border-strong pt-3 space-y-2">
                    <div className="text-[11px] text-nv-soft">Nova oficina (ex: borracharia)</div>
                    <input
                      autoFocus placeholder="Nome *"
                      value={novaOficina.nome}
                      onChange={(e) => setNovaOficina({ ...novaOficina, nome: e.target.value })}
                      className="w-full px-2 py-1.5 border border-nv-border-strong rounded text-[13px]"
                    />
                    <div className="flex gap-2">
                      <input placeholder="Cidade" value={novaOficina.cidade}
                             onChange={(e) => setNovaOficina({ ...novaOficina, cidade: e.target.value })}
                             className="flex-1 px-2 py-1.5 border border-nv-border-strong rounded text-[13px]" />
                      <input placeholder="UF" maxLength={2} value={novaOficina.uf}
                             onChange={(e) => setNovaOficina({ ...novaOficina, uf: e.target.value })}
                             className="w-16 px-2 py-1.5 border border-nv-border-strong rounded text-[13px] uppercase" />
                      <input placeholder="Telefone" value={novaOficina.telefone}
                             onChange={(e) => setNovaOficina({ ...novaOficina, telefone: e.target.value })}
                             className="flex-1 px-2 py-1.5 border border-nv-border-strong rounded text-[13px]" />
                    </div>
                    {criarOficinaMut.isError && (
                      <div className="text-xs text-nv-danger-text bg-nv-danger-bg border border-nv-danger rounded px-2 py-1.5">
                        {(criarOficinaMut.error as any)?.response?.data?.detail || 'Erro ao cadastrar. Tente de novo.'}
                      </div>
                    )}
                    <div className="flex gap-2 justify-end">
                      <button onClick={() => setNovaOficina(null)} disabled={criarOficinaMut.isPending}
                              className="border border-nv-border-strong bg-nv-surface px-3 py-1.5 rounded text-sm">Cancelar</button>
                      <button onClick={() => criarOficinaMut.mutate(novaOficina)}
                              disabled={!novaOficina.nome.trim() || criarOficinaMut.isPending}
                              className="bg-nv-primary text-nv-bg px-3 py-1.5 rounded text-sm font-medium disabled:bg-nv-surface-2 disabled:text-nv-soft">
                        {criarOficinaMut.isPending ? 'Salvando…' : 'Salvar e selecionar'}
                      </button>
                    </div>
                  </div>
                ))}
              </>
            ) : (
              <div className="px-2 py-1.5 border border-nv-border-strong rounded bg-nv-bg font-medium text-[13px]">{os.oficina?.nome || '—'}</div>
            )}
          </div>

          {/* Itens */}
          <div className="card p-5">
            <div className="kpi-label mb-3">4 · Itens</div>
            <table className="w-full text-[12px] dense">
              <thead className="bg-nv-bg text-nv-soft border-y border-nv-border-strong">
                <tr>
                  <th className="text-left">Tipo</th>
                  <th className="text-left">Descrição</th>
                  <th className="text-right">Qtd</th>
                  <th className="text-right">Valor</th>
                  <th className="text-right">Subtotal</th>
                  {podeNegociar && <th className="w-8"></th>}
                </tr>
              </thead>
              <tbody>
                {(os.itens || []).map((it: any) => (
                  <tr key={it.id} className="border-t border-nv-border-strong">
                    <td><span className="badge bg-nv-info-bg text-nv-info">{it.tipo_item}</span></td>
                    <td>{it.descricao}{it.sige_sku && <span className="text-nv-success text-[10px] block">💡 SKU {it.sige_sku}</span>}</td>
                    <td className="text-right font-mono">{Number(it.quantidade).toLocaleString('pt-BR')}</td>
                    <td className="text-right font-mono">{fmtBRL(it.valor_unitario)}</td>
                    <td className="text-right font-medium font-mono">{fmtBRL(it.subtotal)}</td>
                    {podeNegociar && (
                      <td className="text-center">
                        <button
                          onClick={() => delItemMut.mutate(it.id)}
                          disabled={delItemMut.isPending}
                          className="text-nv-danger-text hover:text-nv-danger-text"
                        >
                          🗑
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
                {!(os.itens || []).length && (
                  <tr><td colSpan={podeNegociar ? 6 : 5} className="text-center text-nv-soft py-3">Nenhum item lançado ainda</td></tr>
                )}
              </tbody>
              <tfoot className="border-t-2 border-nv-border-strong">
                <tr className="font-semibold bg-nv-bg">
                  <td colSpan={4} className="text-right pr-2">Total</td>
                  <td className="text-right text-base font-mono text-nv-primary">{fmtBRL(os.valor_total)}</td>
                  {podeNegociar && <td></td>}
                </tr>
              </tfoot>
            </table>

            {podeNegociar && (
              <div className="flex gap-2 items-end mt-3 pt-3 border-t border-nv-border-strong">
                <div className="w-24">
                  <label className="text-[11px] text-nv-soft">Tipo</label>
                  <select
                    value={novoItem.tipo_item}
                    onChange={(e) => setNovoItem({ ...novoItem, tipo_item: e.target.value })}
                    className="w-full px-2 py-1.5 border border-nv-border-strong rounded bg-nv-surface text-[11px]"
                  >
                    <option value="peca">Peça</option>
                    <option value="servico">Serviço</option>
                    <option value="ajuste">Ajuste</option>
                  </select>
                </div>
                <div className="flex-1">
                  <label className="text-[11px] text-nv-soft">Descrição</label>
                  <input
                    type="text"
                    value={novoItem.descricao}
                    onChange={(e) => setNovoItem({ ...novoItem, descricao: e.target.value })}
                    placeholder="Ex: Junta cabeçote / Mão de obra"
                    className="w-full px-2 py-1.5 border border-nv-border-strong rounded"
                  />
                </div>
                <div className="w-20">
                  <label className="text-[11px] text-nv-soft">Qtd</label>
                  <input
                    type="number"
                    value={novoItem.quantidade}
                    onChange={(e) => setNovoItem({ ...novoItem, quantidade: Number(e.target.value) })}
                    className="w-full px-2 py-1.5 border border-nv-border-strong rounded font-mono text-right"
                    step="0.01"
                  />
                </div>
                <div className="w-28">
                  <label className="text-[11px] text-nv-soft">Valor unit.</label>
                  <input
                    type="number"
                    value={novoItem.valor_unitario}
                    onChange={(e) => setNovoItem({ ...novoItem, valor_unitario: Number(e.target.value) })}
                    className="w-full px-2 py-1.5 border border-nv-border-strong rounded font-mono text-right"
                    step="0.01"
                  />
                </div>
                <button
                  onClick={() => addItemMut.mutate(novoItem)}
                  disabled={!podeAdicionarItem || addItemMut.isPending}
                  className={`px-3 py-1.5 rounded text-sm font-medium ${podeAdicionarItem && !addItemMut.isPending ? 'bg-nv-primary text-nv-bg hover:bg-nv-primary-hover' : 'bg-nv-surface-2 text-nv-soft cursor-not-allowed'}`}
                >
                  + Adicionar
                </button>
              </div>
            )}
          </div>

          {/* Anexos (os do óleo ficam no módulo Troca de Óleo) */}
          <div className={`card p-5 ${ehOleo(os) ? 'hidden' : ''}`}>
            <div className="kpi-label mb-3">5 · Anexos</div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <div className="text-[11px] font-medium mb-1.5">📷 Fotos <span className={temFoto ? 'text-nv-success' : 'text-nv-soft'}>({(os.anexos || []).filter((a: any) => a.tipo.startsWith('foto')).length})</span></div>
                <div className="grid grid-cols-3 gap-1.5">
                  {(os.anexos || []).filter((a: any) => a.tipo.startsWith('foto')).map((a: any) => (
                    <div key={a.id} className="relative">
                      <button type="button" onClick={() => setAnexoAberto(a)}
                         className="aspect-square w-full rounded border border-nv-border-strong overflow-hidden block hover:opacity-80">
                        <img src={a.arquivo_url} alt="Foto anexada" className="w-full h-full object-cover" />
                      </button>
                      {podeNegociar && (
                        <button type="button" onClick={() => excluir.pedir(a)} title="Excluir foto"
                                className="absolute top-1 right-1 w-6 h-6 rounded-full bg-[rgba(2,15,26,.75)] text-white text-xs leading-none">✕</button>
                      )}
                    </div>
                  ))}
                  <label className="aspect-square border-2 border-dashed border-nv-border-strong rounded flex flex-col items-center justify-center text-nv-soft text-[10px] cursor-pointer hover:bg-nv-surface-2">
                    <span className="text-2xl">+</span>Foto
                    <input type="file" accept="image/*" capture="environment" className="hidden"
                           onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadMut.mutate({ tipo: 'foto_hodometro', file: f }) }}/>
                  </label>
                </div>
              </div>
              <div>
                <div className="text-[11px] font-medium mb-1.5">📄 NF <span className={temNF ? 'text-nv-success' : 'text-nv-danger-text'}>{temNF ? '✓' : '(obrigatória)'}</span></div>
                {temNF && (
                  <button
                    type="button"
                    onClick={() => setAnexoAberto(nfMaisRecente(os.anexos) ?? null)}
                    className="aspect-[3/1] w-full border-2 rounded flex flex-col items-center justify-center border-nv-success bg-nv-success-bg hover:bg-nv-success-bg mb-1.5"
                  >
                    <span className="text-3xl">📄</span>
                    <span className="font-medium text-sm mt-1">Ver NF anexada</span>
                  </button>
                )}
                {temNF && podeNegociar && (
                  <button type="button" onClick={() => { const nf = nfMaisRecente(os.anexos); if (nf) excluir.pedir(nf) }}
                          className="w-full text-xs text-nv-danger-text hover:underline mb-1.5">Excluir NF</button>
                )}
                <label className={`${temNF ? 'py-1.5' : 'aspect-[3/1]'} w-full border-2 border-dashed rounded flex flex-col items-center justify-center cursor-pointer ${temNF ? 'border-nv-border-strong text-nv-soft text-xs' : 'border-nv-danger bg-nv-danger-bg'}`}>
                  {!temNF && <span className="text-3xl">📄</span>}
                  <span className={`font-medium mt-1 ${temNF ? 'text-xs' : 'text-sm'}`}>{temNF ? 'Substituir NF' : 'Anexar NF'}</span>
                  {!temNF && <span className="text-[9px] text-nv-soft">PDF · JPG · ≤20MB</span>}
                  <input type="file" accept="image/*,application/pdf" className="hidden"
                         onChange={(e) => { const f = e.target.files?.[0]; if (f) uploadMut.mutate({ tipo: 'nf', file: f, substituir: temNF }) }}/>
                </label>
              </div>
            </div>
            {uploadMut.isPending && <div className="text-xs text-nv-warn mt-2">⏳ Enviando...</div>}
          </div>
        </div>

        {/* Sidebar histórico (óleo já nasce encerrada: nada a validar) */}
        {!ehOleo(os) && <div className="card p-5 self-start">
          <div className="kpi-label mb-3">Validação para encerrar</div>
          <div className="space-y-1.5 text-[12px]">
            <div className={`flex items-center gap-2 ${temFoto ? 'text-nv-success' : 'text-nv-soft'}`}>
              {temFoto ? '✓' : '✗'} Foto anexada
            </div>
            <div className={`flex items-center gap-2 ${temNF ? 'text-nv-success' : 'text-nv-danger-text'}`}>
              {temNF ? '✓' : '✗'} NF/comprovante
            </div>
            <div className={`flex items-center gap-2 ${(os.itens || []).length > 0 ? 'text-nv-success' : 'text-nv-danger-text'}`}>
              {(os.itens || []).length > 0 ? '✓' : '✗'} Pelo menos 1 item
            </div>
            <div className={`flex items-center gap-2 ${os.km_veiculo > 0 ? 'text-nv-success' : 'text-nv-danger-text'}`}>
              {os.km_veiculo > 0 ? '✓' : '✗'} KM lido informado
            </div>
          </div>
          {podeEncerrar && os.status === 'em_execucao' && (
            <button onClick={() => executarTransicao('encerrar')} className="btn btn-ok w-full mt-3 justify-center">
              🔒 Encerrar OS
            </button>
          )}
          {os.motivo_aprovacao && (
            <div className={`mt-3 text-[11px] rounded px-2 py-1.5 ${os.motivo_aprovacao === 'auto' ? 'bg-nv-info-bg text-nv-info' : 'bg-nv-success-bg text-nv-success'}`}>
              {os.motivo_aprovacao === 'auto' ? '⚡ Auto-aprovada (abaixo do teto)' : '✓ Aprovada manualmente'}
            </div>
          )}
        </div>}
      </div>

      {/* Modal Alerta */}
      {modalAlerta && (
        <div className="fixed inset-0 bg-[rgba(2,15,26,.7)] flex items-center justify-center z-50 p-4" onClick={(e) => { if (e.target === e.currentTarget) setModalAlerta(false) }}>
          <div className="bg-nv-surface ring-1 ring-nv-border-strong rounded-lg max-w-lg w-full p-5">
            <div className="text-lg font-semibold text-nv-primary mb-3">📲 Enviar alerta WhatsApp</div>
            <div className="mb-3">
              <label className="text-[11px] text-nv-soft">Template</label>
              <select value={tipoAlerta} onChange={(e) => setTipoAlerta(e.target.value)}
                      className="w-full px-2 py-1.5 border border-nv-border-strong rounded bg-nv-surface text-sm">
                <option value="manual">Manual — atualização</option>
                <option value="os_aberta_dias">OS atrasada (+5d)</option>
                <option value="preventiva_proxima">Preventiva próxima</option>
                <option value="solicitar_nf">Solicitar NF à oficina</option>
                <option value="custo_fora_padrao">Custo anômalo</option>
              </select>
            </div>
            <div className="bg-nv-success-bg border border-nv-success rounded p-3 mb-3 text-xs">
              <div className="text-[10px] uppercase text-nv-success font-medium mb-1">Mock no MVP (EVOLUTION_ENABLED=false)</div>
              <div className="text-nv-soft">A integração real entra na Fase 2 com fila Redis + DLQ.</div>
            </div>
            <div className="flex gap-2 justify-end">
              <button onClick={() => setModalAlerta(false)} className="border border-nv-border-strong bg-nv-surface px-3 py-1.5 rounded text-sm">Cancelar</button>
              <button onClick={() => dispatchMut.mutate()} className="bg-nv-success text-nv-bg px-3 py-1.5 rounded text-sm font-medium">Enviar (mock)</button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de motivo (na própria tela — prompt() não funciona no iframe) */}
      {motivoModal && (
        <div className="fixed inset-0 bg-[rgba(2,15,26,.7)] flex items-center justify-center z-50 p-4" onClick={(e) => { if (e.target === e.currentTarget && !transicaoMut.isPending) setMotivoModal(null) }}>
          <div className="bg-nv-surface ring-1 ring-nv-border-strong rounded-lg max-w-md w-full p-5 space-y-3">
            <div className="text-lg font-semibold text-nv-primary">{MOTIVO_TITULO[motivoModal] || 'Motivo'} · OS #{os.id}</div>
            <div className="text-[12px] text-nv-soft">Informe o motivo (obrigatório):</div>
            <textarea
              autoFocus
              value={motivoText}
              onChange={(e) => setMotivoText(e.target.value)}
              rows={3}
              placeholder="Ex.: feito em garantia, duplicado, não autorizado…"
              className="w-full px-2 py-1.5 border border-nv-border-strong rounded text-sm"
            />
            {transicaoMut.isError && (
              <div className="text-xs text-nv-danger-text bg-nv-danger-bg border border-nv-danger rounded px-3 py-2">
                {(transicaoMut.error as any)?.response?.data?.detail || 'Erro. Tente de novo.'}
              </div>
            )}
            <div className="flex gap-2 justify-end pt-1">
              <button onClick={() => setMotivoModal(null)} disabled={transicaoMut.isPending}
                      className="border border-nv-border-strong bg-nv-surface px-3 py-1.5 rounded text-sm">Voltar</button>
              <button onClick={() => transicaoMut.mutate({ acao: motivoModal, motivo: motivoText.trim() })}
                      disabled={!motivoText.trim() || transicaoMut.isPending}
                      className="bg-nv-danger text-nv-bg px-3 py-1.5 rounded text-sm font-medium disabled:bg-nv-surface-2 disabled:text-nv-soft">
                {transicaoMut.isPending ? 'Enviando…' : 'Confirmar'}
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
