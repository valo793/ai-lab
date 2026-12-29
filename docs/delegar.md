# Delegar uma tarefa ao agente local

`scripts/delegar.mjs` entrega uma tarefa ao executor e devolve um patch. Quem chama (o orquestrador) confere e aplica.

```
node scripts/delegar.mjs --projeto PASTA --saida PASTA_NOVA --executor demo.exe \
  --base-url http://127.0.0.1:PORTA/inference --modelo ID \
  --tarefa "..." --mudar src --teste "npm test" [--raciocinio medium] [--minutos 20] [--incluir node_modules]
```

- O agente trabalha em `saida/copia`. A ferramenta só lê o projeto original.
- Num repositório git, copia os arquivos versionados e os novos não ignorados. Sem git, copia tudo menos `node_modules`, `target`, `dist` e afins. Arquivos de segredo nunca são copiados.
- `--mudar` limita o que o agente altera. Mudanças feitas por um comando fora desse limite aparecem em `fora_do_permitido` e dão código de saída 1.
- `--so-ler` troca `--mudar`: o agente só lê e a resposta vem em `resposta`, no relatório.
- `--teste` libera um comando exato. Sem ele, nada roda.
- Saída: `mudancas.patch`, `relatorio.json`, `eventos.jsonl`. Código 0 significa que o modelo encerrou, não que acertou.

## Limite de segurança
Não há isolamento: um comando liberado executa código que o modelo escreveu, com o alcance da conta do usuário, inclusive fora da cópia. Libere `--teste` só para projeto confiável; senão, leia o patch antes e rode os testes depois.

## Como conferir
1. Ler o relatório e o patch inteiro.
2. Rodar os testes por conta própria, com casos que o modelo não viu.
3. Aplicar no original com `git apply` só depois da conferência e da autorização do usuário.

Testes: `EXECUTOR=<demo.exe> node --test tests/delegar/`.
