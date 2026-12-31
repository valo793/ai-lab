# AI Lab

Aplicativo de Windows que usa um modelo de IA da sua própria rede como agente de programação. Ele lê o projeto, propõe mudanças, roda os testes e mostra o que fez. Nada é alterado ou executado sem a sua autorização.

## Como funciona

| Parte | Pasta | Papel |
|---|---|---|
| Aplicativo | `apps/windows` | Janela em Tauri com a interface em React |
| Interface | `packages/ui` | Conversa, diffs e pedidos de autorização |
| Executor | `crates/local-agent` | Lê, edita e roda comandos no PC, em Rust |
| Serviço de conversas | `crates/conversas` | Opcional. Guarda o histórico em SQLite num servidor seu |
| Modelos de fora | `services/modelos` | Opcional. Guarda a chave do OpenRouter num servidor seu e exige a confirmação de que os dados saem |
| Dados e consultas | `services/dados` | Opcional. Mostra seus dados como catálogo, schema e tabela, e roda SQL e Python. Veja [como experimentar](services/dados/README.md) |
| Site de demonstração | `apps/web` | Só a tela de conversa, com dados simulados e sem acesso ao PC |

O modelo pede ferramentas no formato `tool_calls` da OpenAI. O executor confere cada pedido, espera a sua decisão e devolve o resultado. As regras completas estão em [docs/contrato.md](docs/contrato.md).

## Conferir a entrega e anexar arquivos

Abra um arquivo alterado, o cartão **Tarefa encerrada** ou o botão **Mudanças**
para conferir o código e o diff. Use **Ver prévia** para abrir HTML, SVG, imagens
e Markdown. Arraste o divisor do painel ou use as setas com ele em foco. Em telas
estreitas o painel cobre a conversa. Na prévia de HTML, escolha a largura de
celular, tablet ou computador. Use caminhos relativos para os recursos do HTML.

Use o clipe, solte arquivos na conversa ou cole no campo da tarefa. Cada pedido
aceita até 10 anexos. Textos UTF-8 têm limite de 256 KiB por arquivo e 1 MiB no
total. Imagens PNG, JPG e WebP têm limite de 5 MiB cada e exigem um modelo
compatível. Ao retomar uma conversa guardada, envie os anexos novamente.

No site de demonstração, abra `agent-preview.html` com `?estado=previa`,
`?estado=previa-codigo`, `?estado=previa-celular`, `?estado=anexos` ou
`?estado=anexos-sem-imagem`.

## Perguntar aos seus dados

Com o serviço de dados ligado, abra Consultas, crie um arquivo SQL ou Python e use **Pedir à IA**. O modelo escreve o código, o serviço roda e a tela mostra o código, o que foi contado e o resultado. Nos notebooks, a pergunta vira um bloco. Confira a consulta: um número errado também parece plausível. Você pode pedir uma mudança, corrigir um erro ou escrever o código você mesmo.

## Limites de segurança

- No notebook, só um modelo da sua rede responde. Ele recebe a descrição das tabelas e textos que se repetem, como nomes de contas e categorias, mas nunca as linhas nem os resultados.
- O agente só alcança a pasta que você escolher. Arquivos de segredo, como `.env` e chaves, ficam de fora.
- Cada mudança mostra o diff antes e pode ser desfeita enquanto a sessão estiver aberta.
- **Comandos não rodam isolados.** Um comando autorizado tem o mesmo alcance da sua conta do Windows. Libere comandos só em projetos confiáveis.
- O servidor do modelo precisa estar em `http://127.0.0.1` ou em `https`. Para um servidor da sua rede, use um túnel SSH.
- **Modelos de fora da rede podem treinar com o que você envia.** Eles aparecem marcados, nunca são o padrão e só funcionam depois que você confirma, em cada sessão. Qualquer servidor que não esteja em `127.0.0.1` conta como de fora.
- O serviço de conversas não tem login. Mantenha a porta dele em `127.0.0.1` e chegue até ela por túnel SSH.

## Compilar

Você precisa de Windows, Node.js, Rust estável e as ferramentas de compilação C++ da Microsoft.

```powershell
npm ci
npm run build -w @ai-lab/windows
cd apps/windows/src-tauri
cargo build --release --features tauri/custom-protocol
```

O aplicativo fica em `target/release/ai-lab-desktop.exe`.

## Ditar

O botão de microfone transforma sua fala em texto no campo da mensagem. Você revisa e envia: nada sai sozinho.

A transcrição roda no seu computador, só no processador, e entende português. O áudio passa pela memória e não é gravado em disco. No primeiro uso, o aplicativo pede para baixar 199 MB: o programa [whisper.cpp](https://github.com/ggml-org/whisper.cpp) e o modelo Whisper Small, ambos com licença MIT. Os arquivos só são usados se o SHA-256 for o esperado. Eles ficam na pasta `ditado`, em `%LOCALAPPDATA%\local.ailab.desktop`, e apagar essa pasta remove o ditado.

Cada gravação vai até cinco minutos.

## Atualizar

Ao abrir, a cada 30 minutos e quando você usa **Procurar atualização** nas configurações, o aplicativo consulta as versões publicadas neste repositório no GitHub. Se houver uma nova, o botão **Atualizar** aparece no topo. Nada é baixado antes do seu clique. O arquivo só é instalado se a assinatura for válida para aquela versão. Se a troca falhar, a versão atual continua no lugar.

O fluxo `app-windows.yml` monta e publica o aplicativo a cada mudança na `main`. Para usar no seu próprio repositório:

1. Crie as chaves com `npx tauri signer generate`.
2. Guarde a parte privada no segredo `TAURI_SIGNING_PRIVATE_KEY` do GitHub.
3. Ponha a parte pública em `pubkey` e o endereço do seu repositório em `endpoints`, no `tauri.conf.json`.

Sem `pubkey`, o aplicativo não procura atualizações.

## Configurar

Em **Configurações → Conexões**, informe `usuario@servidor` e a porta do serviço
na máquina. O aplicativo abre o túnel usando sua chave SSH e seu `known_hosts`.
As variáveis de ambiente abaixo têm preferência sobre as configurações do app.

| Variável | Uso |
|---|---|
| `AI_LAB_BASE_URL` | Endereço do servidor compatível com a API da OpenAI |
| `AI_LAB_MODEL` | Identificador do modelo |
| `AI_LAB_API_KEY` | Chave do servidor, se ele exigir |
| `AI_LAB_EFFORT` | Nível de raciocínio inicial |
| `AI_LAB_EXTERNAL_URL` | Endereço do [serviço de modelos de fora](services/modelos/README.md). Opcional. O aplicativo avisa e pede confirmação em cada sessão |
| `AI_LAB_CONVERSAS_URL` | Endereço do serviço de conversas, sempre em `http://127.0.0.1:porta` |
| `AI_LAB_DADOS_URL` | Endereço do serviço de dados, sempre em `http://127.0.0.1:porta` |
| `AI_LAB_SIMULADO=1` | Abre com um modelo simulado, para conhecer a interface |

## Testar

```powershell
npm run typecheck
npm run lint
npm test
cargo test --manifest-path crates/local-agent/Cargo.toml
cargo test --manifest-path crates/conversas/Cargo.toml
```

## Licença

[MIT](LICENSE). O código é fornecido como está, sem garantia.

## Cadastrar modelos externos

Abra **Configurações** no app, informe a chave de API e escolha o provedor. Use
**Buscar modelos** para escolher um modelo disponível ou digite o nome do modelo.
Informe o nível de uso dos dados e salve. O provedor pode cobrar pelo uso. Os dados
saem da sua rede em todos os níveis e o app pede confirmação antes de enviá-los.

O app acessa o serviço de modelos por `AI_LAB_EXTERNAL_URL`, que deve apontar para
`127.0.0.1`. Para habilitar o cadastro, configure `COFRE_KEY_FILE` e `COFRE_URL` no
[serviço de modelos](services/modelos/README.md). O banco existente de conversas
recebe a migração automaticamente.

A prévia web usa dados de demonstração em `agent-preview.html?estado=configuracoes`.
