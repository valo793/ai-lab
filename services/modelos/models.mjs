const NETWORK_NOTICE = 'Os dados saem da sua rede.'
const ROUTE_NOTICE = 'O OpenRouter recebe e repassa o pedido.'
const SENSITIVE_NOTICE = 'Não envie senhas, dados pessoais nem código confidencial.'

export const NOTICE = `${NETWORK_NOTICE} O provedor pode guardar os dados e usá-los para treinar modelos. ${SENSITIVE_NOTICE}`

export const MODELS = new Map([
  ['z-ai/glm-5.3:free', {
    name: 'GLM 5.3', provider: 'Decart', policy: 'no_retention',
    efforts: ['low', 'high', 'max'], defaultEffort: 'high', images: false
  }],
  ['google/gemma-4-31b-it:free', {
    name: 'Gemma 4 31B', provider: 'Google AI Studio', policy: 'retains',
    efforts: [], defaultEffort: null, images: true
  }],
  ['nvidia/nemotron-3.5-super-vl:free', {
    name: 'Nemotron 3.5 Super VL', provider: 'NVIDIA', policy: 'trains',
    efforts: [], defaultEffort: null, images: true
  }]
])

const PROVIDER_NOTICES = {
  no_retention: 'Segundo o OpenRouter, a Decart não guarda os dados nem os usa para treinar modelos.',
  retains: 'Segundo o OpenRouter, o Google AI Studio guarda os dados por 55 dias e não os usa para treinar modelos.',
  trains: 'Segundo o OpenRouter, a NVIDIA guarda os dados e os usa para treinar modelos.'
}

export function openRouterDataPolicy(model) {
  return {
    leaves_network: true,
    trains_on_data: !model || model.policy === 'trains',
    retains_data: model?.policy !== 'no_retention',
    ...(model && { provider: model.provider, via: 'OpenRouter' }),
    notice: model ? `${NETWORK_NOTICE} ${ROUTE_NOTICE} ${PROVIDER_NOTICES[model.policy]} ${SENSITIVE_NOTICE}` : NOTICE,
    accept_header: 'X-Data-Exposure: accepted'
  }
}

for (const id of MODELS.keys()) {
  if (!id.endsWith(':free')) throw new Error('A tabela contém um modelo que não é gratuito.')
}
