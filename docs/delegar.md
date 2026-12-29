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
- Se o modelo fica fora da rede, a ferramenta para com código 3 antes de copiar ou enviar qualquer coisa e mostra o aviso. `--aceito-que-os-dados-saem` libera.
- Saída: `mudancas.patch`, `relatorio.json`, `eventos.jsonl`. Código 0 significa que o modelo encerrou, não que acertou.

## Modelos de fora da rede
Alguns modelos rodam fora da rede e **treinam com o que recebem**: a tarefa, os arquivos lidos e as saídas de comandos. Regra para quem delega, pessoa ou agente:

1. Pergunte à pessoa se os dados **deste projeto** podem sair. Uma autorização dada para outro projeto não vale.
2. Só com um sim, use `--aceito-que-os-dados-saem`. Nunca use a opção por conta própria para contornar a recusa.
3. O relatório registra `dados_sairam_da_rede`. Repasse isso no resumo.

O serviço desses modelos recusa qualquer pedido sem o cabeçalho `X-Data-Exposure: accepted`, então a regra vale também para quem não usa esta ferramenta.

## Limite de segurança
Não há isolamento: um comando liberado executa código que o modelo escreveu, com o alcance da conta do usuário, inclusive fora da cópia. Libere `--teste` só para projeto confiável; senão, leia o patch antes e rode os testes depois.

## Como conferir
1. Ler o relatório e o patch inteiro.
2. Rodar os testes por conta própria, com casos que o modelo não viu.
3. Aplicar no original com `git apply` só depois da conferência e da autorização do usuário.

Testes: `EXECUTOR=<demo.exe> node --test tests/delegar/`.
