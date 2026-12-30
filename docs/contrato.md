# Contrato v1 — agente local do AI Lab

Vale para o executor, a interface e o modelo. Uma mudança aqui muda os três.

## Papéis
- **Modelo**: pede ferramentas no formato OpenAI `tool_calls` (`/v1/chat/completions`). Texto livre nunca vira ação.
- **Executor (`crates/local-agent`)**: biblioteca Rust. Valida, pede aprovação, executa, devolve resultado com o mesmo `tool_call_id`. Não abre portas.
- **Interface (`packages/ui`)**: só mostra eventos e envia decisões. No desktop usa Tauri; na web o adaptador do agente não existe.

## Ferramentas do modelo
Caminhos relativos à raiz, com `/`. Argumentos desconhecidos são recusados.

| Nome | Argumentos | Aprovação |
|---|---|---|
| `list_files` | `path?`, `depth?` (máx. 5) | não |
| `search_files` | `query`, `kind`: `name` ou `content`, `path?` | não |
| `read_file` | `path`, `start_line?`, `end_line?` (máx. 400 linhas) | não |
| `create_file` | `path`, `content` | sim (mudança), salvo em `edit` |
| `edit_file` | `path`, `base_sha256`, `edits: [{old_text, new_text}]` (cada `old_text` ocorre uma única vez) | sim (mudança), salvo em `edit` |
| `delete_file` | `path`, `base_sha256` | sim, sempre individual |
| `git_status` | nenhum | não |
| `run_command` | `program`, `args[]`, `cwd?`, `timeout_s?` (padrão 60, máx. 300) | sim, salvo se este comando exato já foi liberado na conversa |

Resultado: `{"ok": true, ...}` ou `{"ok": false, "error": {"code", "message"}}`. `read_file` devolve `sha256` do arquivo inteiro.
Códigos: `outside_root`, `secret_blocked`, `not_found`, `not_text`, `too_large`, `stale_file`, `no_match`, `ambiguous_match`, `denied`, `read_only`, `command_not_allowed`, `timeout`, `cancelled`, `invalid_arguments`, `limit_reached`, `session_closed`, `io`. `reply_cut` é interno: a resposta cortada é pedida de novo uma vez antes de falhar.

Duas recusas seguidas do usuário encerram a tarefa com `status: cancelled`, para o modelo não insistir.

## Regras do executor
1. **Raiz**: caminho canônico conferido no momento da operação, inclusive o pai na criação. Recusar absoluto, `..`, UNC, `\\?\`, `\\.\`, fluxos alternativos (`:`), nomes reservados do Windows e qualquer link simbólico, junção ou reparse point que saia da raiz.
2. **Segredos**: `.env*`, `*.pem`, `*.key`, `*.pfx`, `id_*`, `.ssh`, `.aws`, `.npmrc`, `.git/config` e similares: não listar conteúdo, não ler, não buscar, não editar. A lista mostra só que foram omitidos.
3. **Acesso da conversa**: `read_only` recusa mudanças e comandos sem perguntar; `ask` (padrão) pergunta por cada um; `edit` cria e edita sem perguntar. Excluir sempre pergunta. A resposta `approve_session` passa a conversa para `edit` ou libera aquele comando exato (programa, argumentos e pasta). Só o usuário muda o acesso; `set_access` esquece os comandos liberados, reduzir o acesso para a tarefa, e tudo some ao fechar. Com `edit`, um comando já liberado roda também o código que o agente acabou de mudar.
4. **Edição**: comparar `base_sha256` antes de propor e de novo antes de gravar. Gravação atômica, preservando fim de linha e BOM. Guardar o original para reverter.
5. **Reversão**: só o que o agente mudou, e só se o arquivo ainda estiver como o agente deixou. Senão, `stale_file`.
6. **Processos**: sem shell; `program` resolvido para caminho absoluto fora da raiz, na lista permitida da sessão (padrão: `node`, `npm`, `cargo`, `python`, `git`). `.cmd`/`.bat` só com argumentos seguros. Recusar programa elevado. Job Object com `KILL_ON_JOB_CLOSE`, sem janela, ambiente mínimo sem segredos, saída limitada a 64 KiB por fluxo.
7. **Alcance real**: não há isolamento de rede nem de disco nesta versão. Todo pedido de execução leva `isolated: false`, e a interface avisa que o processo tem o alcance da conta do usuário. O aviso aparece em cada pedido.
8. **Limites**: 40 chamadas e 45 min por tarefa; o tempo à espera da autorização do usuário não conta e não tem limite. Cancelar encerra modelo, ferramentas e processos filhos.
9. **Dados não confiáveis**: conteúdo de arquivo e saída de processo vão ao modelo só como mensagem `tool`. Nunca mudam permissão.
10. **Contexto**: cada resultado vai ao modelo com até 16 mil bytes (`shortened` avisa). Acima de 48 mil bytes de conversa, os resultados mais antigos dão lugar a `omitted`; a tarefa, as mudanças e os dois últimos resultados ficam. O usuário continua vendo tudo.
11. **Memória da conversa**: cada pedido leva um resumo dos anteriores da mesma sessão (pedido, resposta final e arquivos alterados), até 12 mil bytes, do mais novo para o mais antigo. `history` faz o mesmo para uma conversa guardada.
12. **Auditoria**: JSONL local fora da raiz do projeto, com ferramenta, caminho, decisão, código e duração. Sem conteúdo de arquivos ou de prompts.

## Eventos (executor → interface)
Todos com `session_id`, `task_id`, `seq` crescente e `type`:

- `task_started` `{prompt, model, simulated, leaves_network, attachments?}`. Cada anexo contém `{name, mime, size}`.
- `attachment_notice` `{message}` quando o texto dos anexos é cortado pelo limite de contexto.
- `assistant_text` `{text}`
- `tool_requested` `{call_id, tool, summary}`
- `tool_finished` `{call_id, ok, error_code?, duration_ms}`
- `approval_requested` `{approval_id, call_id, kind: "change"|"delete"|"command", change?, command?, granted?}`. `granted: true` só informa: a conversa já tinha liberado e ninguém foi consultado.
  - `change`: `{path, action: "create"|"edit"|"delete", diff, added, removed}` (`diff` unificado)
  - `command`: `{program, args, cwd, timeout_s, isolated}`
- `command_output` `{call_id, stream: "stdout"|"stderr", chunk}`
- `command_finished` `{call_id, exit_code, duration_ms, truncated, timed_out}`
- `change_applied` `{change_id, path, action}` / `change_reverted` `{change_id, path}`
- `task_finished` `{status: "completed"|"cancelled"|"failed"|"limit_reached", message}`

`completed` significa só que o modelo encerrou. A interface não diz que o bug foi resolvido sem um `command_finished` com `exit_code` 0 depois da última mudança.

## Ações (interface → executor)

A pasta é opcional. O primeiro envio abre a sessão se nenhuma estiver aberta. Sem pasta, o modelo recebe uma instrução de assistente geral e nenhuma ferramenta. O executor recusa chamadas inventadas antes de acessar arquivos ou executar comandos.

Um caminho só pode vir do seletor. Adicionar uma pasta a uma conversa em andamento mantém o identificador e o histórico da sessão. Isso exige que a tarefa anterior tenha terminado, usa o acesso recebido (padrão `ask`) e pede novo aceite para modelos de fora da rede.
`open_session {root?: string | null, history?: [{prompt, reply}], access?}` → `{session_id, root, access}` · `attach_root {session_id, root, access?}` → `{session_id, root, access}` · `set_access {session_id, access: "read_only"|"ask"|"edit"}` · `start_task {session_id, prompt, model, effort?, data_exposure_accepted?}` → `{task_id}` · `resolve_approval {approval_id, decision: "approve"|"approve_session"|"deny"}` · `cancel_task {task_id}` · `revert_change {change_id}` · `close_session {session_id}`

Em JSON e TypeScript, os nomes são exatamente estes, em `snake_case`.

## Prévia da entrega

- `read_code {session_id, path}` lê texto UTF-8 até 512 KiB. `open_preview {session_id, path}`
  retorna `{token, url}` para HTML, SVG, PNG, JPEG, GIF e WebP.
- O protocolo `previa` no WebView2 serve somente `GET` em
  `http://previa.localhost/<token>/<caminho>`. O código aleatório tem 192 bits.
  `close_preview {token}` e `close_session {session_id}` revogam o acesso.
  Caminhos do documento e dos recursos relativos passam por `Root::resolve` e
  pela política de segredos. Cada resposta de arquivo tem limite de 16 MiB.
  Recursos locais aceitos incluem CSS, JavaScript, imagens e fontes. Referências
  a partir de `/` ficam fora do caminho do código de acesso.
- O iframe usa `sandbox="allow-scripts"`, com origem opaca e sem acesso ao DOM
  do app. A CSP da prévia permite scripts externos da própria origem e estilos
  locais, inclusive embutidos. Conexões, formulários, frames, objetos, bases e
  workers são bloqueados. As respostas enviam `nosniff`, `no-referrer` e
  `no-store`. A CSP do app só permite frames da origem da prévia.
- No Tauri 2.12.7, `manager/webview.rs` registra os scripts de inicialização do
  IPC como `for_main_frame_only: true`. Em `webview/mod.rs`, `on_message`
  descarta toda chamada cujo `invoke_key` difere do código secreto da instância.
  Protocolos registrados podem ser classificados como locais por `is_local_url`.
  A proteção da prévia depende da chave ficar no frame principal e da separação
  de origens do iframe.

### Conferir no WebView2

1. Em um projeto descartável, faça uma tarefa criar ou alterar um HTML com CSS,
   JavaScript e uma imagem de teste referenciados por caminhos relativos.
2. Confira que o HTML só carrega ao escolher **Prévia**. Use um script local que
   exiba `typeof window.__TAURI_INTERNALS__?.invoke` na página. O valor
   esperado é `undefined`, enquanto os botões do app continuam funcionando.
3. Nas ferramentas do WebView2, confira que o iframe tem origem opaca e as
   diretivas acima. Use apenas arquivos fictícios para conferir a recusa de
   pastas e caminhos protegidos. Feche o painel e confirme que o endereço
   anterior passa a responder 404.

### Controles da interface

O compositor mostra apenas os ícones quando a sua própria largura não comporta
os rótulos. Os tamanhos fixos da prévia HTML mantêm a página centralizada e
reduzem sua escala quando necessário. O painel oferece recarga, quebra de
linhas e cópia por botões de ícone. O código realça tags e atributos HTML e
propriedades CSS. Código, mudanças e anexos usam a barra fina da conversa.

Em **Tarefa encerrada**, a situação e os arquivos precedem **Ver prévia**.
Caminhos longos perdem o começo para preservar o nome do arquivo.
O cartão de mudança da conversa exibe cerca de oito linhas. **Ver mudança
completa** abre a aba **Mudança** no painel.

## Anexos no pedido

`start_task.attachments` é opcional. Cada item leva `name` sem caminho e
`data` em base64. O executor valida a quantidade, os nomes protegidos, os
tipos, os tamanhos, o UTF-8 e a assinatura das imagens. Valem os limites de
10 arquivos, 256 KiB por texto, 1 MiB de texto somado e 5 MiB por PNG, JPG ou WebP.

Na interface, imagens aceitas têm miniaturas de 36 px na composição e os
tamanhos são exibidos em KB e MB. Uma ficha vermelha explica a recusa e
informa que o arquivo não será enviado. O título da ficha lista os tipos
aceitos. Um pedido com texto pode ser enviado com os demais anexos aceitos.

O texto chega ao modelo em bloco delimitado com nome e indicação de que é dado.
O orçamento de contexto limita o texto enviado e gera um aviso quando corta
algum anexo. Imagens entram como partes `image_url` com data URL. O catálogo
expõe `images` a partir de `images: true` ou da modalidade `image` em
`input_modalities` ou `architecture.input_modalities`. Ausência significa
modelo sem suporte. No catálogo do serviço, só
`nvidia/nemotron-3.5-super-vl:free` anuncia suporte.

O aceite para modelos de fora da rede abrange os anexos. Eventos e histórico
guardam os metadados do anexo. Para usar o conteúdo em uma tarefa retomada,
o usuário deve reenviar o arquivo.

## Conversas guardadas
Só existem com `AI_LAB_CONVERSAS_URL` (sempre `http://127.0.0.1:porta`, por túnel SSH); sem ela, a conversa dura até fechar o app. Quem fala com o serviço (`crates/conversas`) é o Rust, nunca a página. O conteúdo é `{versao: 1, raiz, eventos}`. Conversas sem pasta são guardadas com `raiz: ""` e aparecem como **Conversa** na lista.
Uma conversa guardada abre só para leitura. **Continuar** abre direto quando a conversa não tem pasta. Com pasta, o caminho precisa ter sido escolhido pelo seletor durante a execução atual. Caso contrário, o app pede a confirmação da pasta. As permissões voltam para só leitura e mudanças antigas não podem mais ser desfeitas.
Se a conversa mudou em outro lugar, o app guarda uma cópia em vez de sobrescrever.

## Cadastro de modelos externos

O serviço de modelos oferece estas rotas JSON com as mesmas regras de Host e Origin
de `/v1/models`:

- `GET /v1/custom-models/keys` retorna `{keys: [{provider, base_url?, ending}], removed}`.
  `removed` conta os modelos do catálogo fixo que saíram da lista.
  Cada provedor e endereço tem uma chave padrão. Só o endereço de Outro aparece
  em `base_url`. `ending` contém os quatro últimos caracteres quando a chave tem
  pelo menos 20 caracteres, ou `null`. Um serviço antigo pode responder 404 e o
  app segue sem chaves guardadas.
- `POST /v1/custom-models/discover` recebe `provider`, `base_url` opcional e
  `key` ou `key_from: 'saved'`. Retorna `{models: [{id, name}]}` ou
  `{models: [], manual: true}` quando o provedor não oferece catálogo.
  Com `remember: true`, também retorna `discovery_token`, válido por cinco minutos.
- `POST /v1/custom-models` recebe `provider`, `base_url` opcional, `model`, `name`
  opcional e `policy`. Envie uma única credencial: `key`, `discovery_token`
  ou `key_from` com `'saved'` ou com o ID de um modelo do mesmo provedor e endereço.
  Retorna o modelo cadastrado com status 201.
- A primeira chave vira padrão. Envie `default_key: true` para trocar o padrão
  dos próximos cadastros. Os modelos existentes continuam com suas chaves.
  Para entradas antigas, vale a mais recente. Ao apagar o modelo com a chave
  padrão, a preferência passa para outro com a mesma chave ou para o mais
  recente do grupo. A chave do servidor serve de padrão do OpenRouter quando
  o usuário ainda não definiu outra ou apagou todos os modelos do grupo.
- `DELETE /v1/custom-models/<id>` recebe o ID completo retornado no cadastro,
  inclusive o prefixo `custom/`. Retorna 204. Com o ID de um modelo do catálogo
  fixo, só tira o modelo da lista.
- `PATCH /v1/custom-models/<id>` muda `name`, `policy` e `key` de um modelo
  cadastrado. Os campos são opcionais. A chave nova substitui a antiga em todos
  os modelos do mesmo provedor e endereço que a usam. Retorna 204.
- `POST /v1/custom-models/restore` traz de volta os modelos do catálogo fixo que
  saíram da lista. Retorna 204.
- `GET /v1/models` inclui os cadastrados com `name`, `custom: true`, `provider`,
  `policy` e `data_policy`. Passe o ID gerado pelo serviço a
  `POST /v1/chat/completions` e confirme com `X-Data-Exposure: accepted`.

Os valores de `provider` são `openrouter`, `openai`, `anthropic`, `gemini`, `groq`,
`mistral`, `nvidia` e `other`. Para `other`, informe uma `base_url` HTTPS compatível com a API
da OpenAI. O nível aceita `trains`, `retains`, `no_retention` e `unknown` (padrão).
O cadastro respeita o nível informado. `unknown` indica que se deve presumir
retenção e treino. Na busca do OpenRouter, os modelos do catálogo fixo também
trazem `policy`. A tela usa esse nível como sugestão editável. Para um modelo
`:free` do OpenRouter sem indicação no catálogo, a sugestão é `trains`.

O catálogo fixo de `GET /v1/models` informa `name`, `policy` e `data_policy` por
modelo. Todos os modelos externos anunciam `leaves_network: true`. Nas respostas
do chat, `X-Data-Policy` começa com `leaves-network; trains-on-data; retains-data`
e reflete o nível assim que o serviço identifica o modelo. Para `retains`,
omite `trains-on-data`. Para `no_retention`, envia apenas `leaves-network`.
O serviço envia `provider.data_collection: 'deny'` ao OpenRouter quando o nível
é `no_retention`.

No serviço de conversas, `GET /cofre` retorna `{version, block}`. O estado inicial é
`{version: 0, block: ""}`. `PUT /cofre` recebe os mesmos campos, com um bloco opaco
de até 256 KiB. Confirma a gravação com a nova versão, ou retorna 409 se a versão
informada divergir. As operações exigem Host local aceito, `X-AI-Lab: 1` e ausência
de Origin. O cadastro também retorna 409 em caso de disputa e 503 quando o cofre
está indisponível.
