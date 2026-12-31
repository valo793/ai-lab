# Dados

Serviço HTTP em Node.js 24 que lê uma pasta de dados com o DuckDB e mostra o que há nela: catálogos, tabelas, colunas, amostras e de onde vem cada uma. Ele também guarda as pastas, os arquivos e os notebooks de quem usa.

Um **conceito** é uma definição com nome, como "Gastos". Ele diz em SQL quais linhas contam e explica em português o que entra e o que fica de fora. Quando a regra depende de uma escolha da pessoa, o conceito traz a pergunta e as opções.

Toda tabela tem um endereço de três partes, `catálogo.schema.tabela`, como `financas.dia_a_dia.gastos`. Conceitos seguem a mesma regra. Os nomes curtos das primeiras versões, como `meu.gastos`, continuam valendo nas consultas.

Um **arquivo** guarda uma consulta em SQL ou um código em Python. Um **notebook** junta perguntas em SQL, textos e gráficos. O serviço guarda as consultas, não os resultados: eles são calculados de novo a cada abertura.

## Pipelines próprias

Uma pipeline roda em sequência arquivos SQL ou Python do workspace. Cada passo grava uma tabela em `lab.bronze`, `lab.silver` ou `lab.gold`. O passo seguinte já pode consultar a tabela gravada. As fontes continuam disponíveis para leitura. Um passo SQL recebe um único `SELECT`. Um passo Python precisa terminar com um DataFrame do pandas ou do Spark, ou uma Series do pandas. Para gravar, o Python local precisa de pyarrow e a ponte precisa ser compatível com o pedido de gravação. O limite é de 24 MiB de Parquet por passo Python.

As rotas ficam em `/v1/lab/pipelines`. Use `POST /{id}/rodar` para enfileirar uma execução e `GET /{id}/execucoes` para ver as últimas 100. A agenda diária usa a hora e o fuso escolhidos e recupera o horário do dia se o serviço voltar depois dele. Se um passo falhar, as tabelas dos passos concluídos ficam disponíveis.

O serviço guarda as pipelines e as execuções no `workspace.sqlite`, e as tabelas em Parquet em `<estado>/lab/`. Apagar a pipeline remove suas tabelas e execuções. A pasta e os arquivos do workspace continuam disponíveis.

## Experimentar com dados inventados

```bash
npm run exemplo -w @ai-lab/dados -- ./dados-exemplo
DADOS_PASTA=./dados-exemplo PORT=18095 npm start -w @ai-lab/dados
```

No PowerShell, defina antes `$env:DADOS_PASTA` e `$env:PORT`. O exemplo também cria a pasta `dados-exemplo-estado`, com arquivos e notebooks prontos. O aplicativo mostra as áreas Consultas e Catálogo quando `AI_LAB_DADOS_URL` aponta para o serviço, por exemplo `http://127.0.0.1:18095`.

## Ontologias próprias

Uma ontologia reúne conceitos e ligações entre eles. Cada conceito escolhe campos, nomes e filtros de uma tabela do catálogo, de um conceito de pacote ou de uma tabela do lab. A visão fica em `ontologia.<id da ontologia>.<id do conceito>`. A chave e as ligações ajudam a escrever consultas com JOIN.

`GET /v1/ontologias` lista por nome. `POST /v1/ontologias` recebe `{nome}` e cria uma ontologia vazia. `PUT /v1/ontologias/{id}` recebe a `revisao` atual e pode trocar `nome`, `descricao` e `conceitos`. `DELETE /v1/ontologias/{id}` apaga a ontologia e suas visões.

As definições ficam em `workspace.sqlite`. As contagens são feitas na leitura. Se uma base ou coluna sumir ou um filtro ficar incompatível, o conceito continua guardado e informa o erro.

## Rodar Python

Para ligar o Python local, aponte `DADOS_PYTHON` para um executável com o pandas instalado, por exemplo `DADOS_PYTHON=python`. O código lê os dados pelo módulo `ailab`:

```python
import ailab

gastos = ailab.tabela("financas.dia_a_dia.gastos")
maiores = ailab.sql("SELECT * FROM financas.dia_a_dia.gastos ORDER BY valor_reais DESC LIMIT 10")
gastos.groupby("conta").valor_reais.sum()
```

As duas funções devolvem um DataFrame. O último valor do código vira a tabela do resultado, e o que ele imprime aparece acima.

> **O Python local roda com as permissões do serviço.** Ele alcança os arquivos e a rede que o serviço alcança, então ligue só no seu computador e com código que você leu. O processo recebe um ambiente limpo e para em 60 segundos, mas isso não é isolamento. A imagem Docker do serviço não traz Python.

### Na máquina da fonte, com Spark

Sem `DADOS_PYTHON`, o código roda pela [ponte](#ler-fontes-reais), num contêiner isolado na máquina da fonte. Lá o código também tem o `spark`:

```python
gastos = spark.table("financas.dia_a_dia.gastos")
gastos.groupBy("conta").sum("valor_reais")
```

`spark.sql` aceita os mesmos endereços. A sessão abre no primeiro uso, o que leva alguns segundos. Monte a imagem na raiz do repositório:

```bash
docker build -f services/dados/python/Dockerfile -t ai-lab-python .
```

E acrescente à configuração da ponte:

```json
"python": {
  "comando": ["docker", "run", "--rm", "-i", "--init", "--pull", "never", "--network", "none", "--read-only", "--tmpfs", "/tmp:size=1g",
    "--memory", "3g", "--cpus", "2", "--pids-limit", "512", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "ai-lab-python"],
  "prazo": 120
}
```

O contêiner não tem rede, pastas nem senhas: só recebe as tabelas que o código pedir, e a ponte repassa os pedidos. Roda um código por vez; os outros esperam até um minuto pela vez. As leituras ao vivo continuam enquanto isso.

## Ler fontes reais

Com `DADOS_ENTRADA` no lugar de `DADOS_PASTA`, o serviço começa vazio e lê fontes por meio de uma ponte. Ele nunca se conecta à fonte: a [ponte](ponte/ponte.py) roda ao lado dela, liga para o serviço e fica esperando. Quando alguém abre uma tabela ou roda uma consulta, o serviço pede, e a ponte lê a fonte e entrega. Assim o serviço não guarda a senha do banco nem precisa alcançar a rede dele, e ninguém abre uma porta para a fonte.

A ponte usa só o Python e nunca escreve na fonte:

| Conexão | Como lê |
| --- | --- |
| `postgres` | Abre uma transação de leitura, em que o banco recusa qualquer escrita. |
| `sqlite` | Lê uma cópia do arquivo. |
| `arquivos` | Lê os arquivos Parquet ou JSON de uma pasta, como a automação os guarda. |

```bash
python3 ponte.py configuracao.json --conferir
python3 ponte.py configuracao.json
```

O primeiro comando mostra quanto viria de cada tabela, sem enviar nada. O segundo fica ligado: rode-o como serviço, por exemplo no systemd. A configuração fica assim, com caminhos relativos a ela:

```json
{
  "destino": "http://127.0.0.1:18095",
  "chave": "chave-de-envio",
  "pacote": "pacote.json",
  "parametros": { "usuario": "42" },
  "conexoes": {
    "banco": { "tipo": "postgres", "comando": ["psql", "-d", "loja"] },
    "fila": { "tipo": "sqlite", "arquivo": "/srv/loja/fila.sqlite" },
    "camadas": { "tipo": "arquivos", "pasta": "/srv/loja/camadas" }
  }
}
```

O pacote descreve a fonte: camadas, tabelas e conceitos, como no `catalogo.json`. Cada camada diz a `conexao`, e cada tabela traz a `consulta` que a preenche e os `tipos` das colunas. No PostgreSQL, a consulta usa os parâmetros como `:'usuario'`.

Numa conexão de arquivos, a tabela diz também quais são, em `arquivos`, e pode deixar nomes de fora, em `menos`. A consulta usa o SQL do DuckDB e lê a visão `arquivos`:

```json
{
  "arquivos": "gold/*.json",
  "menos": "*.report.json",
  "consulta": "SELECT lote, unnest(itens).tipo AS tipo FROM arquivos",
  "tipos": { "lote": "VARCHAR", "tipo": "VARCHAR" }
}
```

Só as colunas de `tipos` ficam no serviço. Cada entrega troca a fonte inteira de uma vez; se algo falhar, a leitura anterior continua no ar. Cada consulta lê a fonte de novo; só pedidos feitos no mesmo instante, com até 2 segundos entre eles, dividem uma leitura. Se a fonte não responder em 15 segundos, a resposta traz os últimos dados guardados, a hora deles e `parada: true`, e o aplicativo avisa.

### A pipeline

O pacote pode trazer `pipeline` na raiz:

```json
{
  "nome": "Cargas",
  "descricao": "Arquivos por etapa",
  "etapas": [{
    "id": "bronze",
    "nome": "Bronze",
    "descricao": "Arquivos de entrada",
    "conexao": "camadas",
    "pasta": "bronze",
    "tabelas": ["bronze.arquivos"],
    "nomes": "SELECT arquivo_id AS arquivo, nome FROM bronze.arquivos"
  }]
}
```

Para mostrar a automação em si, a pipeline e as etapas aceitam mais dois campos, também opcionais:

```json
{
  "execucoes": { "conexao": "agenda", "avisos": { "4": "Há arquivos atrasados" }, "novidades": "SELECT quando, nome, texto FROM bronze.historico" },
  "etapas": [{ "id": "bronze", "codigo": { "conexao": "fontes", "arquivos": ["carga/leitura.py"] } }]
}
```

- `execucoes` vem do registro do systemd. A conexão é `{"tipo": "systemd", "unidade": "carga", "rodar": true}`, e a ponte lê `carga.service` e `carga.timer`. Sem `rodar`, ninguém começa uma execução pelo app. `avisos` explica os códigos de saída que pedem atenção, mas não são falha. `novidades` diz o que mudou em cada arquivo, com `quando` em ISO UTC, e cada linha entra na execução daquele momento.
- `codigo` lista os arquivos que fazem a etapa. A conexão é `{"tipo": "codigo", "comando": ["tar", "-C", "/srv/carga", "-c", "."]}`: o comando escreve um tar, que a ponte abre na memória e do qual só tira os arquivos da lista.

A etapa aponta para uma conexão de `arquivos` e uma pasta relativa a ela, e a ponte só abre o que está ali dentro. `tabelas` liga a etapa às tabelas do catálogo. O `SELECT` opcional em `nomes` dá a cada arquivo o nome que a pessoa conhece: `arquivo` é o pedaço do caminho que o identifica, e `nome` é o título.

A lista traz os arquivos da etapa e das subpastas, dos mais novos para os mais antigos, até 1.000. Ao abrir, o conteúdo define o formato: PDF vem em `base64`, Parquet e CSV em `colunas` e até 200 `linhas`, JSON e texto em `texto` com até 200 mil caracteres. `cortado` avisa quando há mais. Binários trazem só tamanho e data, e arquivos acima de 10 MiB trazem `grande: true`. Os pedidos de arquivo têm prazo de 15 segundos (504) e precisam de uma ponte conectada (503).

## Pasta de dados

O arquivo `catalogo.json` descreve as fontes, as camadas, as tabelas e os conceitos. Veja [o exemplo](exemplo/catalogo.json). Uma camada pode ser um banco DuckDB (`duckdb`) ou arquivos Parquet (`parquet`) e JSON (`json`). Tabelas do banco que o catálogo não descreve também aparecem.

Estes campos organizam a árvore e a linhagem:

| Campo | Onde fica | Para que serve |
| --- | --- | --- |
| `esquema` | Camada ou conceito | O endereço `catálogo.schema`. Sem ele, a camada usa o nome da fonte e o seu, e o conceito fica em `conceitos.geral`. |
| `esquemas` | Raiz do arquivo | Uma descrição para cada `catálogo.schema`. |
| `vem_de` | Tabela | Os endereços das tabelas que a alimentam. A linhagem dos conceitos sai do SQL deles. |

O serviço lê o catálogo ao iniciar. Reinicie depois de mudar o arquivo ou de consertar uma camada que não abriu.

| Variável | Para que serve |
| --- | --- |
| `DADOS_PASTA` | Pasta pronta, com o `catalogo.json`. |
| `DADOS_ENTRADA` | Pasta onde o serviço guarda a última leitura de cada fonte. Use esta ou `DADOS_PASTA`. |
| `DADOS_CHAVE_ARQUIVO` | Arquivo com a chave de envio, de pelo menos 32 caracteres. Obrigatória com `DADOS_ENTRADA`. |
| `DADOS_PYTHON` | Executável do Python local. Tem prioridade sobre a execução pela ponte. Veja [Rodar Python](#rodar-python). |
| `DADOS_MEMORIA` | Quanto o DuckDB pode usar. O padrão é `512MB`. |
| `DADOS_ESTADO` | Pasta onde ficam as escolhas da pessoa (`decisoes.json`) e o workspace (`workspace.sqlite`). O padrão é o nome da pasta de dados com `-estado` no fim. Deixe fora da pasta de dados. |
| `PORT` e `DADOS_ENDERECO` | Porta e endereço do serviço. O padrão é `127.0.0.1:8080`. |

## Rotas

| Rota | Resposta |
| --- | --- |
| `GET /health` | Indica se o serviço está no ar. |
| `GET /v1/ponte/{fonte}` | A ponte espera aqui por até 25 segundos. `ler: true` pede uma leitura e `pedido` solicita uma operação, inclusive rodar Python. Exige `Authorization: Bearer <chave>`. |
| `PUT /v1/ponte/{fonte}/{pedido}` | Entrega o resultado do pedido. O Python envia `{"fim": {...}}` ou `{"erro": "demorou"}` ou `{"erro": "python_falhou"}`. Exige a mesma chave e o corpo em gzip. |
| `PUT /v1/ponte/{fonte}/{pedido}/consulta` | Recebe `{"consulta": "…"}` enquanto o Python roda e devolve as colunas ou `{"erro": "…"}`. Exige a mesma chave e o corpo em gzip. |
| `PUT /v1/fontes` | Troca a leitura de uma fonte. Exige a mesma chave e o corpo em gzip. |
| `GET /v1/catalogo` | Catálogos, schemas e tabelas. |
| `GET /v1/pipelines` | Pipelines por fonte, com etapas e tabelas, endereços completos e contagem de linhas. |
| `GET /v1/pipelines/{fonte}/execucoes` | A agenda e as execuções dos últimos 7 dias, até 200, com o registro e as novidades de cada uma. |
| `POST /v1/pipelines/{fonte}/rodar` | Começa uma execução agora, se a pipeline deixa. |
| `GET /v1/pipelines/{fonte}/{etapa}/codigo` | O código da etapa, só para ler. |
| `GET /v1/pipelines/{fonte}/{etapa}/arquivos` | A pasta da etapa e os arquivos dela. |
| `GET /v1/pipelines/{fonte}/{etapa}/arquivo?caminho=…` | Abre um arquivo da etapa. |
| `GET /v1/itens/{id}` | Um conceito ou uma tabela, com colunas, 20 linhas de amostra, a linhagem e onde é usado. |
| `PUT /v1/itens/{id}/decisao` | Guarda a escolha enviada em `{"opcao": "…"}`. |
| `POST /v1/consulta` | Roda o `{"sql": "…"}` e devolve até 1.000 linhas, com os conceitos e as tabelas que ele usa. |
| `POST /v1/consulta/arquivo` | Recebe `{"codigo": "…", "tipo": "sql" ou "python", "formato": "csv" ou "xlsx"}`, roda de novo e devolve o arquivo com todas as linhas, até 1 GB. O Excel aceita até 1.048.575 linhas, e uma tabela do Python, até 24 MiB de Parquet. Prepara um arquivo por vez. |
| `POST /v1/python` | Roda localmente ou na ponte de uma fonte ligada. Recebe o `{"codigo": "…"}` e devolve a tabela, o que foi impresso e o erro com a linha. Responde 409 se o Python estiver desligado. |
| `POST /v1/contexto` | Descreve tabelas, campos e regras para um modelo escrever o SQL da `{"pergunta": "…"}`. Leva nomes e valores que se repetem, nunca linhas inteiras. |
| `GET /v1/workspace` | Pastas, arquivos, resumo dos notebooks e se há Python. |
| `POST /v1/pastas`, `PUT` e `DELETE /v1/pastas/{id}` | Cria, muda e apaga pastas. Só uma pasta vazia pode ser apagada. |
| `POST /v1/arquivos`, `GET`, `PUT` e `DELETE /v1/arquivos/{id}` | Cria, abre, guarda e apaga arquivos. O `PUT` muda só o que recebe; um texto novo leva a `revisao` lida, como nos notebooks. |
| `POST /v1/notebooks`, `GET`, `PUT` e `DELETE /v1/notebooks/{id}` | Cria, abre, guarda e apaga notebooks. O `PUT` leva a `revisao` lida; se outra janela guardou antes, a resposta é 409. |

## Limites

As fontes abrem só para leitura, o DuckDB não alcança arquivos fora da pasta e a rota de consulta aceita só um comando de leitura por vez. Quem escreve o `catalogo.json` escreve SQL que o serviço executa: use só catálogos seus. O serviço não tem login; publique a porta só em `127.0.0.1`. Cada leitura tem 15 segundos. Nada disso limita o Python, que é explicado acima.
