/**
 * OS nova aberta pelo módulo Pendências SIGE do Clavis: chega com o pagamento na URL
 * (/os/nova?placa=&data=&valor=&servico=&chave=). O valor pago vira o 1º item da OS.
 */
export interface Preenchida { placa: string; servico: string; descricao: string; valor: number; valorTexto: string }

export function lerPreenchida(search: string): Preenchida | null {
  const q = new URLSearchParams(search)
  const valor = Number(q.get('valor'))
  if (!(valor > 0)) return null
  const servico = (q.get('servico') || 'Conserto').slice(0, 120)
  const data = (q.get('data') || '').split('-').reverse().join('/')
  const chave = (q.get('chave') || '').replace(/\D/g, '')
  const valorTexto = valor.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
  return {
    placa: (q.get('placa') || '').toUpperCase().replace(/[^A-Z0-9]/g, ''),
    servico, valor, valorTexto,
    descricao: `${servico}. Pago em ${data}: ${valorTexto}${chave ? ` (SIGE ${chave})` : ''}.`,
  }
}

export const itensDe = (p: Preenchida | null) =>
  p ? [{ tipo_item: 'servico', descricao: p.servico, quantidade: 1, valor_unitario: p.valor }] : []
