# Dados

Serviço HTTP em Node.js 24 que lê uma pasta de dados com o DuckDB e mostra o que há nela: tabelas, campos, amostras e conceitos.

Um **conceito** é uma definição com nome, como "Gastos". Ele diz em SQL quais linhas contam e explica em português o que entra e o que fica de fora. Quando a regra depende de uma escolha da pessoa, o conceito traz a pergunta e as opções.

## Experimentar com dados inventados

```bash
npm run exemplo -w @ai-lab/dados -- ./dados-exemplo
DADOS_PASTA=./dados-exemplo PORT=18095 npm start -w @ai-lab/dados
```

No PowerShell, defina antes `$env:DADOS_PASTA` e `$env:PORT`. O aplicativo mostra a área Dados quando `AI_LAB_DADOS_URL` aponta para o serviço, por exemplo `http://127.0.0.1:18095`.

## Pasta de dados

O arquivo `catalogo.json` descreve as fontes, as camadas, as tabelas e os conceitos. Veja [o exemplo](exemplo/catalogo.json). Uma camada pode ser um banco DuckDB (`duckdb`) ou arquivos Parquet (`parquet`) e JSON (`json`). Tabelas do banco que o catálogo não descreve também aparecem.

O serviço lê o catálogo ao iniciar. Reinicie depois de mudar o arquivo ou de consertar uma camada que não abriu.

| Variável | Para que serve |
| --- | --- |
| `DADOS_PASTA` | Pasta com o `catalogo.json`. Obrigatória. |
| `DADOS_ESTADO` | Arquivo onde ficam as escolhas da pessoa. O padrão é `decisoes.json` dentro da pasta. |
| `PORT` e `DADOS_ENDERECO` | Porta e endereço do serviço. O padrão é `127.0.0.1:8080`. |

## Rotas

| Rota | Resposta |
| --- | --- |
| `GET /health` | Indica se o serviço está no ar. |
| `GET /v1/catalogo` | Conceitos, fontes, camadas e tabelas. |
| `GET /v1/itens/{id}` | Um conceito ou uma tabela, com campos, 20 linhas de amostra e ligações. |
| `PUT /v1/itens/{id}/decisao` | Guarda a escolha enviada em `{"opcao": "…"}`. |

## Limites

As fontes abrem só para leitura, o DuckDB não alcança arquivos fora da pasta e nenhuma rota aceita SQL. Quem escreve o `catalogo.json` escreve SQL que o serviço executa: use só catálogos seus. O serviço não tem login; publique a porta só em `127.0.0.1`. Cada leitura tem 15 segundos.
