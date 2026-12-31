"""Roda um código Python e devolve o que ele mostrou e o valor da última linha.

Conversa em linhas de JSON com quem o abriu: recebe o código, pede as tabelas e entrega o resultado.
Não usa rede nem senha. O isolamento do código é de quem abre este processo.
"""
import ast
import base64
import io
import json
import math
import os
import re
import sys
import traceback
import types
from datetime import date, datetime, timezone
from decimal import Decimal
from uuid import uuid4

import pandas as pd

LINHAS, TAMANHO, TEXTO, SAIDA = 1000, 1_500_000, 200, 100_000
ARQUIVO = '<arquivo>'
LIMITE_PARQUET = 24 * 1024 * 1024


def enviar(mensagem):
    envia.write(json.dumps(mensagem, ensure_ascii=False) + '\n')
    envia.flush()


class Saida(io.StringIO):
    def write(self, texto):
        cabe = SAIDA - self.tell()
        return super().write(texto if len(texto) <= cabe else texto[:max(cabe, 0)])


class Erro(Exception):
    """Uma consulta que não rodou."""


def coluna(tipo, valores):
    vazio = None in valores
    if tipo in ('TINYINT', 'SMALLINT', 'INTEGER', 'BIGINT', 'UTINYINT', 'USMALLINT', 'UINTEGER', 'UBIGINT', 'HUGEINT', 'UHUGEINT'):
        numeros = [None if valor is None else int(valor) for valor in valores]
        try:
            return pd.Series(numeros, dtype='Int64' if vazio else 'int64')
        except OverflowError:
            return pd.Series(numeros, dtype='float64')
    if tipo in ('DOUBLE', 'FLOAT') or tipo.startswith('DECIMAL'):
        return pd.Series([None if valor is None else float(valor) for valor in valores], dtype='float64')
    if tipo == 'DATE' or tipo.startswith('TIMESTAMP'):
        return pd.Series(pd.to_datetime(valores, format='ISO8601', errors='coerce'))
    if tipo == 'BOOLEAN':
        return pd.Series(valores, dtype='boolean' if vazio else 'bool')
    return pd.Series(valores, dtype='object')


def consultar(consulta):
    enviar({'consulta': consulta})
    resposta = json.loads(recebe.readline())
    if 'erro' in resposta:
        raise Erro(resposta['erro'])
    return resposta


def sql(consulta):
    """Roda uma consulta de leitura e devolve um DataFrame."""
    resposta = consultar(consulta)
    tabela = pd.DataFrame(dict(enumerate(map(coluna, resposta['tipos'], resposta['valores']))))
    tabela.columns = resposta['nomes']
    return tabela


def selecionar(nome):
    if not isinstance(nome, str) or not all(parte.isidentifier() for parte in nome.split('.')):
        raise Erro('Use o nome completo da tabela, como catalogo.esquema.tabela.')
    return 'SELECT * FROM ' + nome


def tabela(nome):
    """Lê uma tabela inteira pelo nome completo, como catalogo.esquema.tabela."""
    return sql(selecionar(nome))


TIPOS_SPARK = {
    'TINYINT': ('tinyint', int), 'SMALLINT': ('smallint', int), 'INTEGER': ('int', int),
    'BIGINT': ('bigint', int), 'BOOLEAN': ('boolean', bool), 'DATE': ('date', date.fromisoformat),
    'DOUBLE': ('double', float), 'FLOAT': ('double', float),
}
TIPOS_SAIDA_SPARK = {'tinyint': 'BIGINT', 'smallint': 'BIGINT', 'int': 'BIGINT', 'bigint': 'BIGINT',
                    'float': 'DOUBLE', 'double': 'DOUBLE', 'boolean': 'BOOLEAN', 'date': 'DATE',
                    'timestamp': 'TIMESTAMP', 'timestamp_ntz': 'TIMESTAMP'}
TRECHO_SQL = re.compile(
    r"""--[^\n]*|/\*.*?\*/|'(?:''|\\.|[^'])*'|"(?:""|\\.|[^"])*"|\x60(?:\x60\x60|[^\x60])*\x60"""
    r"|(?<![\w.])(?:[a-z_]\w*\.){1,2}[a-z_]\w*(?!\w)", re.I | re.S)


def instante(valor):
    valor = datetime.fromisoformat(valor)
    return valor if valor.tzinfo is not None else valor.replace(tzinfo=timezone.utc)


class Spark:
    def __init__(self, tabelas):
        self._tabelas = {nome.lower(): nome for nome in tabelas}
        self._visoes = {}
        self._sessao = None

    def _abrir(self):
        if self._sessao is None:
            try:
                from pyspark.sql import SparkSession
            except ImportError:
                raise Erro('O Spark não está disponível aqui.') from None
            self._sessao = (SparkSession.builder.master('local[2]').appName('Python')
                            .config('spark.ui.enabled', 'false')
                            .config('spark.driver.memory', '1g')
                            .config('spark.sql.shuffle.partitions', '2')
                            .config('spark.sql.session.timeZone', 'UTC')
                            .config('spark.sql.execution.arrow.pyspark.enabled', 'true')
                            .getOrCreate())
            self._sessao.sparkContext.setLogLevel('ERROR')
            # O mesmo erro já volta como resposta; aqui ele sairia de novo, com a pilha inteira.
            from pyspark.logger import PySparkLogger
            for nome in ('DataFrameQueryContextLogger', 'SQLQueryContextLogger'):
                PySparkLogger.getLogger(nome).disabled = True
        return self._sessao

    def table(self, nome):
        sessao = self._abrir()
        if nome.count('.') != 2 and nome.lower() not in self._tabelas:
            return sessao.table(nome)
        resposta = consultar(selecionar(nome))
        esquema, dados = [], []
        for nome, tipo, valores in zip(resposta['nomes'], resposta['tipos'], resposta['valores']):
            if tipo.startswith('TIMESTAMP'):
                campo, converter = 'timestamp', instante
            elif tipo.startswith('DECIMAL'):
                campo, converter = 'double', float
            else:
                campo, converter = TIPOS_SPARK.get(tipo, ('string', str))
            esquema.append('`' + nome.replace('`', '`' * 2) + '`' + ' ' + campo)
            dados.append([None if valor is None else converter(valor) for valor in valores])
        return sessao.createDataFrame(zip(*dados), ', '.join(esquema))

    def sql(self, consulta, *args, **opcoes):
        sessao = self._abrir()

        def substituir(trecho):
            nome = trecho.group()
            chave = nome.lower()
            if chave not in self._tabelas:
                return nome
            if chave not in self._visoes:
                visao = '_ailab_' + uuid4().hex
                self.table(self._tabelas[chave]).createOrReplaceTempView(visao)
                self._visoes[chave] = visao
            return self._visoes[chave]

        return sessao.sql(TRECHO_SQL.sub(substituir, consulta), *args, **opcoes)

    def __getattr__(self, nome):
        return getattr(self._abrir(), nome)


def tabela_spark(valor):
    colunas = [{'nome': nome, 'tipo': 'DOUBLE' if tipo.startswith('decimal(') else TIPOS_SAIDA_SPARK.get(tipo, 'VARCHAR')}
               for nome, tipo in valor.dtypes]
    amostra = valor.limit(LINHAS + 1).collect()
    return limitar(colunas, ([celula(float(item) if isinstance(item, Decimal) else item, False) for item in linha]
                                    for linha in amostra[:LINHAS]), len(amostra))


def celula(valor, dia):
    if valor is None or valor is pd.NaT or valor is pd.NA:
        return None
    if isinstance(valor, pd.Timestamp):
        return valor.strftime('%Y-%m-%d' if dia else '%Y-%m-%d %H:%M:%S')
    valor = valor.item() if hasattr(valor, 'item') else valor
    if isinstance(valor, float):
        return valor if math.isfinite(valor) else None
    if isinstance(valor, bool) or isinstance(valor, int) and abs(valor) < 2 ** 53:
        return valor
    texto = str(valor)
    return texto if len(texto) <= TEXTO else texto[:TEXTO] + '…'


def com_indice(valor):
    if isinstance(valor, pd.Series):
        valor = valor.to_frame('valor' if valor.name is None else valor.name)
    # Um número de linha sem nome não diz nada a quem lê; um índice com nome é um dado.
    if any(valor.index.names) or not pd.api.types.is_integer_dtype(valor.index):
        valor = valor.reset_index(names=[nome or 'indice' for nome in valor.index.names])
    return valor


def nome_coluna(nome):
    return '_'.join(map(str, nome)).strip('_') if isinstance(nome, tuple) else str(nome)


def em_tabela(valor):
    """As colunas e linhas de um DataFrame ou de uma Series."""
    return amostrar(com_indice(valor))


def amostrar(valor):
    mostradas = valor.head(LINHAS)
    colunas, dados = [], []
    for posicao, nome in enumerate(valor.columns):
        serie, dia = mostradas.iloc[:, posicao], False
        if pd.api.types.is_datetime64_any_dtype(serie):
            dia = bool((serie.dropna() == serie.dropna().dt.normalize()).all())
            tipo = 'DATE' if dia else 'TIMESTAMP'
        else:
            tipo = ('BOOLEAN' if pd.api.types.is_bool_dtype(serie) else 'BIGINT' if pd.api.types.is_integer_dtype(serie)
                    else 'DOUBLE' if pd.api.types.is_float_dtype(serie) else 'VARCHAR')
        colunas.append({'nome': nome_coluna(nome), 'tipo': tipo})
        dados.append([celula(item, dia) for item in serie])
    return limitar(colunas, zip(*dados), len(valor))


def em_parquet(valor, spark):
    try:
        import pyarrow as pa
        import pyarrow.parquet as pq
    except ImportError:
        raise Erro('Instale pyarrow no Python para gravar tabelas da pipeline.') from None

    if spark and hasattr(valor, 'toArrow'):
        tabela = valor.toArrow()
        amostra = amostrar(tabela.slice(0, LINHAS + 1).to_pandas())
    else:
        if spark:
            valor = valor.toPandas()
        valor = com_indice(valor)
        nomes = [nome_coluna(nome) for nome in valor.columns]
        if len({nome.lower() for nome in nomes}) != len(nomes):
            raise Erro('O resultado tem colunas com nomes repetidos.')
        tabela = pa.Table.from_pandas(valor.set_axis(nomes, axis=1), preserve_index=False)
        amostra = amostrar(valor)

    class Parquet(io.BytesIO):
        def write(self, dados):
            if self.tell() + len(dados) > LIMITE_PARQUET:
                raise Erro('A tabela Python passou de 24 MiB de Parquet.')
            return super().write(dados)

    arquivo = Parquet()
    pq.write_table(tabela, arquivo)
    return {**amostra, 'parquet': base64.b64encode(arquivo.getbuffer()).decode('ascii')}


def limitar(colunas, dados, total):
    linhas, tamanho = [], 0
    for linha in dados:
        tamanho += len(json.dumps(linha, ensure_ascii=False).encode())
        if tamanho > TAMANHO:
            break
        linhas.append(linha)
    return {'colunas': colunas, 'linhas': linhas, 'cortado': len(linhas) < total}


def explicar(erro):
    if isinstance(erro, SyntaxError) and erro.filename == ARQUIVO:
        return f'Linha {erro.lineno}: {erro.msg}'
    onde = [quadro.lineno for quadro in traceback.extract_tb(erro.__traceback__) if quadro.filename == ARQUIVO]
    texto = str(erro) if isinstance(erro, Erro) else f'{type(erro).__name__}: {erro}'
    if type(erro).__module__.startswith(('pyspark.', 'py4j.')):
        mensagem = str(erro)
        if mensagem.startswith('An error occurred while calling ') and '\n' in mensagem:
            mensagem = mensagem.split('\n', 1)[1].lstrip(': ')
        texto = re.split(r'\s*SQLSTATE: |\n\s*(?:JVM stacktrace:|at |== SQL|== DataFrame)', mensagem, maxsplit=1)[0].strip()
    return (f'Linha {onde[-1]}: ' if onde else '') + texto[:2000]


def rodar(codigo, tabelas=(), gravar=False):
    resultado = {'colunas': [], 'linhas': [], 'cortado': False}
    try:
        arvore = ast.parse(codigo, ARQUIVO)
        ultima = arvore.body.pop() if arvore.body and isinstance(arvore.body[-1], ast.Expr) else None
        spark = Spark(tabelas)
        ailab = types.ModuleType('ailab', 'Leitura das tabelas do catálogo.')
        ailab.__dict__.update(tabela=tabela, sql=sql, Erro=Erro, spark=spark)
        sys.modules['ailab'] = ailab
        nomes = {'__name__': '__main__', 'spark': spark}
        exec(compile(arvore, ARQUIVO, 'exec'), nomes)
        valor = eval(compile(ast.Expression(ultima.value), ARQUIVO, 'eval'), nomes) if ultima else None
        e_spark = isinstance(valor, getattr(sys.modules.get('pyspark.sql'), 'DataFrame', ()))
        if gravar:
            if not e_spark and not isinstance(valor, (pd.DataFrame, pd.Series)):
                raise Erro('Termine o código com a tabela que ele deve gravar.')
            resultado = em_parquet(valor, e_spark)
        elif isinstance(valor, (pd.DataFrame, pd.Series)):
            resultado = em_tabela(valor)
        elif e_spark:
            resultado = tabela_spark(valor)
        elif valor is not None:
            print(valor)
    except BaseException as erro:  # sys.exit() e KeyboardInterrupt também voltam como resposta
        resultado['erro'] = explicar(erro)
    return resultado


if __name__ == '__main__':
    # A entrada e a saída do processo são reservadas para o protocolo.
    recebe = os.fdopen(os.dup(0), encoding='utf-8')
    envia = os.fdopen(os.dup(1), 'w', encoding='utf-8', newline='\n')
    nada = os.open(os.devnull, os.O_RDWR)
    os.dup2(nada, 0)
    os.dup2(nada, 1)
    os.close(nada)
    pedido = json.loads(recebe.readline())
    mostrado = sys.stdout = sys.stderr = Saida()
    fim = rodar(pedido['codigo'], pedido.get('tabelas', []), pedido.get('gravar') is True)
    enviar({'fim': {**fim, 'saida': mostrado.getvalue()[:2000] if pedido.get('gravar') is True else mostrado.getvalue()}})
