import { ErroDeDados } from './erro.mjs'

const CARACTERES = 200_000

function pipelineDa(dados, fonte) {
  const pipeline = dados.motor.definicao.fontes.find(item => item.id === fonte)?.pipeline
  if (!pipeline) throw new ErroDeDados(404, 'pipeline_ausente', 'Pipeline não encontrada.')
  return pipeline
}

async function pedir(ponte, fonte, acao, etapa, certo, mensagem) {
  const resultado = await ponte.arquivo(fonte, acao, etapa, '')
  if (resultado.erro !== undefined || !certo(resultado)) throw new ErroDeDados(502, 'automacao_falhou', mensagem)
  return resultado
}

/** As execuções que a máquina da automação registrou, cada uma com os arquivos que mexeu. */
export async function execucoes(dados, ponte, fonte) {
  const pipeline = pipelineDa(dados, fonte)
  if (!pipeline.execucoes) throw new ErroDeDados(404, 'execucoes_ausentes', 'Esta pipeline não informa as execuções.')
  const { agenda, itens } = await pedir(ponte, fonte, 'execucoes', undefined, ({ agenda, itens }) => agenda && Array.isArray(itens), 'Não foi possível ver as execuções na origem.')
  const novidades = pipeline.execucoes.novidades ? await dados.motor.novidades(pipeline.execucoes.novidades) : []
  const janelas = itens.map(item => ({ ...item, novidades: [] }))
  for (const [quando, nome, texto] of novidades) {
    // Quem anota o arquivo corta os segundos, então ele pode parecer um pouco anterior ao começo. A lista vem da mais nova.
    const momento = Date.parse(quando)
    janelas.find(({ inicio, fim }) => momento > Date.parse(inicio) - 1000 && (!fim || momento <= Date.parse(fim)))?.novidades.push({ nome, texto })
  }
  return { agenda, itens: janelas }
}

export async function codigoDaEtapa(dados, ponte, fonte, id) {
  const etapa = pipelineDa(dados, fonte).etapas.find(etapa => etapa.id === id)
  if (!etapa?.codigo.length) throw new ErroDeDados(404, 'codigo_ausente', 'Esta etapa não tem código para mostrar.')
  const { arquivos } = await pedir(ponte, fonte, 'codigo', etapa.id, ({ arquivos }) => Array.isArray(arquivos) && arquivos.length, 'Não foi possível ler o código na origem.')
  return arquivos.map(({ nome, texto }) => ({ nome, texto: texto.slice(0, CARACTERES) }))
}

export async function rodar(dados, ponte, fonte) {
  if (!pipelineDa(dados, fonte).execucoes?.pode_rodar) throw new ErroDeDados(403, 'rodar_negado', 'Esta pipeline não aceita execuções pedidas pelo app.')
  await pedir(ponte, fonte, 'rodar', undefined, ({ pedido }) => pedido === true, 'A origem não conseguiu começar a execução.')
  return { pedido: true }
}
