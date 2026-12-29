# Modelos de fora da rede

> **Atenção à privacidade.** Os dados saem da sua rede. A NVIDIA e o OpenRouter recebem tudo o que for enviado: pedidos, trechos de arquivos e saídas de comandos. A NVIDIA guarda e usa para treinar modelos. Não envie senhas, dados pessoais nem código confidencial.

Serviço HTTP em Node.js 24 que guarda a chave do OpenRouter no servidor e encaminha conversas para dois modelos gratuitos da NVIDIA. Consulte `GET /v1/models` para ver os modelos, os níveis de raciocínio e a política de dados. `GET /health` indica se o serviço está no ar.

## Chave

O serviço lê a chave do arquivo indicado em `OPENROUTER_API_KEY_FILE`. No desenvolvimento, `OPENROUTER_API_KEY` também vale. A chave nunca aparece em respostas, erros ou registros.

A imagem é montada pela raiz do repositório: `docker build -f services/modelos/Dockerfile .`. Ela escuta na porta 8080, roda sem root e aceita `--read-only`. O serviço não tem login: publique a porta só em `127.0.0.1` e chegue até ela por túnel SSH.

## Uso por um agente

O agente pode consultar os modelos. Antes de enviar uma conversa, deve mostrar o aviso e pedir à pessoa responsável autorização para enviar aqueles dados. Sem autorização, deve parar.

Exemplo em Node.js 24 com uma mensagem de demonstração. A primeira chamada recebe 403. A segunda só pode ser executada depois que a pessoa autorizar o envio.

```js
const url = 'http://localhost:8080/v1/chat/completions'
const body = JSON.stringify({
  model: 'nvidia/nemotron-3-ultra-550b-a55b:free',
  messages: [{ role: 'user', content: 'Explique o que é uma tríade musical.' }]
})

const chat = (headers = {}) => fetch(url, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', ...headers },
  body
})

const response = await chat()
console.log(await response.json())
```

Depois que a pessoa responsável autorizar, faça uma nova chamada na mesma sessão.

```js
const accepted = await chat({ 'X-Data-Exposure': 'accepted' })
console.log(await accepted.json())
```

## Limites e testes

O OpenRouter limita o uso gratuito a 20 pedidos por minuto e 50 por dia, ou 1.000 por dia para contas que já compraram US$ 10 em créditos. Tentativas que falham também contam. Cada pedido tem uma tentativa, com prazo de quase 5 minutos. O pedido e a resposta podem ter até 8 MiB cada. O serviço aceita chamadas locais sem cabeçalho `Origin`, respostas completas e ferramentas do tipo `function`. O modelo Ultra usa raciocínio `high` por padrão.

Rode `npm test -w @ai-lab/modelos` com Node.js 24 ou mais novo. Os testes usam um OpenRouter falso local e dispensam uma chave real.

## Modelos cadastrados

Defina `COFRE_KEY_FILE` com o caminho para um arquivo de segredo aleatório, montado
somente para leitura no serviço de modelos. Guarde uma cópia da chave-mestra em local
seguro. Defina `COFRE_URL` com a URL HTTP interna do serviço de conversas, por exemplo
`http://app:8080/cofre`. Mantenha essa rota na rede privada da implantação.

O serviço de modelos cifra a lista com AES-256-GCM e gera um nonce aleatório a cada
gravação. O serviço de conversas guarda somente o bloco cifrado e sua versão no SQLite.
Se faltar configuração ou o cofre estiver ilegível, o catálogo fixo continua disponível
e as alterações no cadastro recebem 503.

O cadastro aceita OpenRouter, OpenAI, Anthropic, Google Gemini, Groq, Mistral e
provedores compatíveis com a API da OpenAI. A API verifica o endereço IP no momento
em que abre cada conexão HTTPS e recusa redirecionamentos. Cada chave fica vinculada
ao provedor e ao endereço HTTPS registrados.

Os modelos cadastrados podem cobrar pelo uso. Qualquer chamada de conversa a esses
modelos exige `X-Data-Exposure: accepted`, mesmo quando o provedor declara não
guardar dados. O nível dos dados é informado por quem faz o cadastro.
