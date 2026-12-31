import { closeSync, openSync, writeSync } from 'node:fs'
import { crc32, deflateRawSync } from 'node:zlib'
import { ErroDeDados } from './erro.mjs'

// O Excel não abre mais linhas que isso, contando a dos títulos, nem um texto maior.
const LINHAS_EXCEL = 1_048_576
const TEXTO_EXCEL = 32_767
const TAMANHO = 1024 * 1024 * 1024
export const FORMATOS = {
  csv: 'text/csv; charset=utf-8',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
}
const grande = mensagem => new ErroDeDados(413, 'grande_demais', mensagem)

function abrirArquivo(caminho) {
  const arquivo = openSync(caminho, 'wx')
  let tamanho = 0
  return {
    get tamanho() { return tamanho },
    escrever(bytes) {
      tamanho += bytes.length
      if (tamanho > TAMANHO) throw grande('Este resultado passa de 1 GB. Filtre um pouco e tente de novo.')
      for (let feito = 0; feito < bytes.length;) feito += writeSync(arquivo, bytes, feito)
    },
    fechar: () => closeSync(arquivo)
  }
}

const celulaCsv = valor => {
  if (valor === null) return ''
  const texto = String(valor)
  return /[",\r\n]/.test(texto) ? '"' + texto.replaceAll('"', '""') + '"' : texto
}

async function csv(arquivo, colunas, blocos) {
  const linhas = conteudo => Buffer.from(conteudo.map(linha => linha.map(celulaCsv).join(',') + '\r\n').join(''))
  // Sem esta marca, o Excel troca os acentos.
  arquivo.escrever(Buffer.from('\ufeff'))
  arquivo.escrever(linhas([colunas]))
  for await (const bloco of blocos) arquivo.escrever(linhas(bloco))
}

const xml = texto => texto.replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
const textoXlsx = (valor, estilo = '') => `<c t="inlineStr"${estilo}><is><t xml:space="preserve">${xml(valor.slice(0, TEXTO_EXCEL))}</t></is></c>`

function celulaXlsx(valor, tipo) {
  if (valor === null) return '<c/>'
  if (typeof valor === 'number') return `<c><v>${valor}</v></c>`
  if (typeof valor === 'boolean') return `<c t="b"><v>${Number(valor)}</v></c>`
  if (tipo === 'DATE' || /^TIMESTAMP(_|$)/.test(tipo)) {
    // O Excel conta os dias desde 1900 e erra os de antes de março daquele ano.
    const dias = Date.parse(valor.replace(' ', 'T').replace(/(\.\d{3})\d+$/, '$1') + (tipo === 'DATE' ? '' : 'Z')) / 86_400_000 + 25_569
    if (dias >= 61 && dias < 2_958_466) return `<c s="${tipo === 'DATE' ? 1 : 2}"><v>${dias}</v></c>`
  }
  return textoXlsx(String(valor))
}

/** Sem largura, uma data aparece como ########. */
const largura = (nome, tipo) => Math.min(40, Math.max(nome.length + 3, tipo === 'VARCHAR' ? 28 : tipo.startsWith('TIMESTAMP') ? 18 : 12))

const CABECA = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const FOLHA = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const TIPO = 'application/vnd.openxmlformats-officedocument.spreadsheetml'
const PARTES = {
  '[Content_Types].xml': `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${TIPO}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${TIPO}.styles+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${TIPO}.worksheet+xml"/></Types>`,
  '_rels/.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  'xl/workbook.xml': `<workbook xmlns="${FOLHA}" xmlns:r="${REL}"><sheets><sheet name="Resultado" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  'xl/_rels/workbook.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
  // 0 comum, 1 data, 2 data e hora, 3 título.
  'xl/styles.xml': `<styleSheet xmlns="${FOLHA}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="4"><xf xfId="0"/><xf numFmtId="14" applyNumberFormat="1" xfId="0"/><xf numFmtId="22" applyNumberFormat="1" xfId="0"/><xf fontId="1" applyFont="1" xfId="0"/></cellXfs></styleSheet>`
}

/** Um zip em que cada parte é escrita em pedaços: cada pedaço comprimido termina em um limite de byte e o último fecha a parte. */
function abrirZip(arquivo) {
  const indice = []
  const campos = ({ soma, menor, maior }) => { const b = Buffer.alloc(12); b.writeUInt32LE(soma); b.writeUInt32LE(menor, 4); b.writeUInt32LE(maior, 8); return b }
  const comum = Buffer.from([20, 0, 8, 8, 8, 0, 0, 0, 0x21, 0])
  return {
    parte(nome) {
      const parte = { nome: Buffer.from(nome), inicio: arquivo.tamanho, soma: 0, menor: 0, maior: 0 }
      const tamanhos = Buffer.alloc(4)
      tamanhos.writeUInt16LE(parte.nome.length)
      arquivo.escrever(Buffer.concat([Buffer.from('PK\x03\x04'), comum, Buffer.alloc(12), tamanhos, parte.nome]))
      const comprimir = (texto, fim) => {
        const bytes = Buffer.from(texto), saida = deflateRawSync(bytes, { finishFlush: fim ? 4 : 2 })
        parte.soma = crc32(bytes, parte.soma)
        parte.maior += bytes.length
        parte.menor += saida.length
        if (parte.maior > 0xffffffff) throw grande('Este resultado é grande demais para o Excel. Baixe em CSV.')
        arquivo.escrever(saida)
      }
      return {
        escrever: texto => comprimir(texto),
        fechar(texto) {
          comprimir(texto, true)
          arquivo.escrever(Buffer.concat([Buffer.from('PK\x07\x08'), campos(parte)]))
          indice.push(parte)
        }
      }
    },
    fechar() {
      const inicio = arquivo.tamanho
      for (const parte of indice) {
        const resto = Buffer.alloc(18)
        resto.writeUInt16LE(parte.nome.length)
        resto.writeUInt32LE(parte.inicio, 14)
        arquivo.escrever(Buffer.concat([Buffer.from('PK\x01\x02'), Buffer.from([20, 0]), comum, campos(parte), resto, parte.nome]))
      }
      const fim = Buffer.alloc(22)
      fim.write('PK\x05\x06', 'latin1')
      fim.writeUInt16LE(indice.length, 8)
      fim.writeUInt16LE(indice.length, 10)
      fim.writeUInt32LE(arquivo.tamanho - inicio, 12)
      fim.writeUInt32LE(inicio, 16)
      arquivo.escrever(fim)
    }
  }
}

async function xlsx(arquivo, colunas, blocos, tipos) {
  const zip = abrirZip(arquivo)
  for (const [nome, conteudo] of Object.entries(PARTES)) zip.parte(nome).fechar(CABECA + conteudo)
  const folha = zip.parte('xl/worksheets/sheet1.xml')
  folha.escrever(`${CABECA}<worksheet xmlns="${FOLHA}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${colunas.map((nome, i) => `<col min="${i + 1}" max="${i + 1}" width="${largura(nome, tipos[i])}" customWidth="1"/>`).join('')}</cols><sheetData><row>${colunas.map(nome => textoXlsx(nome, ' s="3"')).join('')}</row>`)
  let linhas = 1
  for await (const bloco of blocos) {
    linhas += bloco.length
    if (linhas > LINHAS_EXCEL) throw grande('O Excel só abre até 1.048.575 linhas. Baixe em CSV.')
    folha.escrever(bloco.map(linha => `<row>${linha.map((valor, i) => celulaXlsx(valor, tipos[i])).join('')}</row>`).join(''))
  }
  folha.fechar('</sheetData></worksheet>')
  zip.fechar()
}

/** Grava as linhas num arquivo, um bloco por vez, sem juntar tudo na memória. */
export async function gravarPlanilha(caminho, formato, { colunas, tipos, blocos }) {
  const arquivo = abrirArquivo(caminho)
  try { await (formato === 'csv' ? csv : xlsx)(arquivo, colunas, blocos, tipos) } catch (erro) {
    if (!/^E[A-Z]+$/.test(erro.code)) throw erro
    throw new ErroDeDados(507, 'sem_espaco', `Não foi possível montar o arquivo no servidor (${erro.code}).`)
  } finally { arquivo.fechar() }
}
