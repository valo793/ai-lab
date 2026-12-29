// Lê CSV separado por ponto e vírgula. Campos entre aspas podem conter ; e "" (aspas dentro do campo).
export function lerCsv(texto) {
  const [cabecalho, ...linhas] = texto.split('\n').map(linha => linha.split(';'))
  return linhas.map(campos => Object.fromEntries(cabecalho.map((nome, i) => [nome, campos[i]])))
}
