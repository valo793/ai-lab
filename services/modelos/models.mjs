export const NOTICE = 'Os dados saem da sua rede. A NVIDIA e o OpenRouter recebem tudo o que for enviado: pedidos, trechos de arquivos e saídas de comandos. A NVIDIA guarda e usa para treinar modelos. Não envie senhas, dados pessoais nem código confidencial.'

export const MODELS = new Map([
  ['nvidia/nemotron-3-ultra-550b-a55b:free', { efforts: ['none', 'medium', 'high'], defaultEffort: 'high' }],
  ['nvidia/nemotron-3.5-super-vl:free', { efforts: [], defaultEffort: null, images: true }]
])

for (const id of MODELS.keys()) {
  if (!id.endsWith(':free')) throw new Error('A tabela contém um modelo que não é gratuito.')
}
