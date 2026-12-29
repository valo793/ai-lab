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
| Site de demonstração | `apps/web` | Só a tela de conversa, com dados simulados e sem acesso ao PC |

O modelo pede ferramentas no formato `tool_calls` da OpenAI. O executor confere cada pedido, espera a sua decisão e devolve o resultado. As regras completas estão em [docs/contrato.md](docs/contrato.md).

## Limites de segurança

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

## Configurar

O aplicativo lê variáveis de ambiente:

| Variável | Uso |
|---|---|
| `AI_LAB_BASE_URL` | Endereço do servidor compatível com a API da OpenAI |
| `AI_LAB_MODEL` | Identificador do modelo |
| `AI_LAB_API_KEY` | Chave do servidor, se ele exigir |
| `AI_LAB_EFFORT` | Nível de raciocínio inicial |
| `AI_LAB_EXTERNAL_URL` | Endereço do [serviço de modelos de fora](services/modelos/README.md). Opcional. O aplicativo avisa e pede confirmação em cada sessão |
| `AI_LAB_CONVERSAS_URL` | Endereço do serviço de conversas, sempre em `http://127.0.0.1:porta`. Sem ela, a conversa dura até fechar o aplicativo |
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
