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
| `create_file` | `path`, `content` | sim (mudança) |
| `edit_file` | `path`, `base_sha256`, `edits: [{old_text, new_text}]` (cada `old_text` ocorre uma única vez) | sim (mudança) |
| `delete_file` | `path`, `base_sha256` | sim, sempre individual |
| `git_status` | nenhum | não |
| `run_command` | `program`, `args[]`, `cwd?`, `timeout_s?` (padrão 60, máx. 300) | sim, por execução |

Resultado: `{"ok": true, ...}` ou `{"ok": false, "error": {"code", "message"}}`. `read_file` devolve `sha256` do arquivo inteiro.
Códigos: `outside_root`, `secret_blocked`, `not_found`, `not_text`, `too_large`, `stale_file`, `no_match`, `ambiguous_match`, `denied`, `command_not_allowed`, `timeout`, `cancelled`, `invalid_arguments`, `limit_reached`, `session_closed`, `io`. `reply_cut` é interno: a resposta cortada é pedida de novo uma vez antes de falhar.

Duas recusas seguidas do usuário encerram a tarefa com `status: cancelled`, para o modelo não insistir.

## Regras do executor
1. **Raiz**: caminho canônico conferido no momento da operação, inclusive o pai na criação. Recusar absoluto, `..`, UNC, `\\?\`, `\\.\`, fluxos alternativos (`:`), nomes reservados do Windows e qualquer link simbólico, junção ou reparse point que saia da raiz.
2. **Segredos**: `.env*`, `*.pem`, `*.key`, `*.pfx`, `id_*`, `.ssh`, `.aws`, `.npmrc`, `.git/config` e similares: não listar conteúdo, não ler, não buscar, não editar. A lista mostra só que foram omitidos.
3. **Permissões da sessão**: começa em leitura. Edição e execução são ligadas pelo usuário, separadas, e somem ao fechar.
4. **Edição**: comparar `base_sha256` antes de propor e de novo antes de gravar. Gravação atômica, preservando fim de linha e BOM. Guardar o original para reverter.
5. **Reversão**: só o que o agente mudou, e só se o arquivo ainda estiver como o agente deixou. Senão, `stale_file`.
6. **Processos**: sem shell; `program` resolvido para caminho absoluto fora da raiz, na lista permitida da sessão (padrão: `node`, `npm`, `cargo`, `python`, `git`). `.cmd`/`.bat` só com argumentos seguros. Recusar programa elevado. Job Object com `KILL_ON_JOB_CLOSE`, sem janela, ambiente mínimo sem segredos, saída limitada a 64 KiB por fluxo.
7. **Alcance real**: não há isolamento de rede nem de disco nesta versão. Todo pedido de execução leva `isolated: false`, e a interface avisa que o processo tem o alcance da conta do usuário. Sem a confirmação `trusted_project` da sessão, `run_command` é recusado.
8. **Limites**: 40 chamadas e 45 min por tarefa; o tempo à espera da autorização do usuário não conta e não tem limite. Cancelar encerra modelo, ferramentas e processos filhos.
9. **Dados não confiáveis**: conteúdo de arquivo e saída de processo vão ao modelo só como mensagem `tool`. Nunca mudam permissão.
10. **Contexto**: cada resultado vai ao modelo com até 16 mil bytes (`shortened` avisa). Acima de 48 mil bytes de conversa, os resultados mais antigos dão lugar a `omitted`; a tarefa, as mudanças e os dois últimos resultados ficam. O usuário continua vendo tudo.
11. **Memória da conversa**: cada pedido leva um resumo dos anteriores da mesma sessão (pedido, resposta final e arquivos alterados), até 12 mil bytes, do mais novo para o mais antigo. `history` faz o mesmo para uma conversa guardada.
12. **Auditoria**: JSONL local fora da raiz do projeto, com ferramenta, caminho, decisão, código e duração. Sem conteúdo de arquivos ou de prompts.

## Eventos (executor → interface)
Todos com `session_id`, `task_id`, `seq` crescente e `type`:

- `task_started` `{prompt, model, simulated, leaves_network}`
- `assistant_text` `{text}`
- `tool_requested` `{call_id, tool, summary}`
- `tool_finished` `{call_id, ok, error_code?, duration_ms}`
- `approval_requested` `{approval_id, call_id, kind: "change"|"delete"|"command", change?, command?}`
  - `change`: `{path, action: "create"|"edit"|"delete", diff, added, removed}` (`diff` unificado)
  - `command`: `{program, args, cwd, timeout_s, isolated}`
- `command_output` `{call_id, stream: "stdout"|"stderr", chunk}`
- `command_finished` `{call_id, exit_code, duration_ms, truncated, timed_out}`
- `change_applied` `{change_id, path, action}` / `change_reverted` `{change_id, path}`
- `task_finished` `{status: "completed"|"cancelled"|"failed"|"limit_reached", message}`

`completed` significa só que o modelo encerrou. A interface não diz que o bug foi resolvido sem um `command_finished` com `exit_code` 0 depois da última mudança.

## Ações (interface → executor)
`open_session {root, history?: [{prompt, reply}]}` → `{session_id, root, permissions}` · `set_permissions {session_id, edit, execute, trusted_project}` · `start_task {session_id, prompt, model, effort?, data_exposure_accepted?}` → `{task_id}` · `resolve_approval {approval_id, decision: "approve"|"deny"}` · `cancel_task {task_id}` · `revert_change {change_id}` · `close_session {session_id}`

Em JSON e TypeScript, os nomes são exatamente estes, em `snake_case`.

## Conversas guardadas
Só existem com `AI_LAB_CONVERSAS_URL` (sempre `http://127.0.0.1:porta`, por túnel SSH); sem ela, a conversa dura até fechar o app. Quem fala com o serviço (`crates/conversas`) é o Rust, nunca a página. O conteúdo é `{versao: 1, raiz, eventos}`.
Uma conversa guardada abre só para leitura. Para continuar, o usuário confirma a pasta: o caminho que veio do servidor não abre nada sozinho, e as permissões voltam para leitura. Mudanças antigas não podem mais ser desfeitas.
Se a conversa mudou em outro lugar, o app guarda uma cópia em vez de sobrescrever.
