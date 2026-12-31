import contextlib
import io
import sys
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import executar

with patch.dict(sys.modules, {'pyspark': None}):
    assert executar.rodar('x = 1')['colunas'] == []
    assert executar.rodar('from ailab import spark\nspark.range(1)')['erro'] == (
        'Linha 2: O Spark não está disponível aqui.')


with TemporaryDirectory() as pasta:
    pacote = Path(pasta) / 'pyspark'
    pacote.mkdir()
    (pacote / '__init__.py').touch()
    (pacote / 'sql.py').write_text("""
class DataFrame:
    def __init__(self, dados, esquema):
        self.dados = list(dados)
        self.dtypes = [tuple(campo.replace(chr(96), '').split()) for campo in esquema.split(', ')]

    def createOrReplaceTempView(self, nome):
        SparkSession.builder.visoes[nome] = self

    def show(self):
        print('amostra')

    def limit(self, quantidade):
        assert quantidade == 1001
        self.dados = self.dados[:quantidade]
        return self

    def collect(self):
        return self.dados


class Sessao:
    visoes = {}
    consultas = []
    iniciou = 0

    def master(self, valor):
        assert valor == 'local[2]'
        return self

    def appName(self, nome):
        return self

    def config(self, chave, valor):
        self.opcoes[chave] = valor
        return self

    def getOrCreate(self):
        self.iniciou += 1
        self.sparkContext = self
        return self

    def setLogLevel(self, nivel):
        assert nivel == 'ERROR'

    def createDataFrame(self, dados, esquema):
        return DataFrame(dados, esquema)

    def sql(self, consulta):
        self.consultas.append(consulta)
        return next(iter(self.visoes.values()))

    def range(self, quantidade):
        return DataFrame(((n,) for n in range(quantidade)), 'valor bigint')

    def falhar(self):
        erro = type('FalhaSpark', (Exception,), {'__module__': 'pyspark.sql'})
        raise erro('Mensagem útil SQLSTATE: 42703;\\nplano\\n\\nJVM stacktrace:\\n   at java.exemplo')


class SparkSession:
    builder = Sessao()
    builder.opcoes = {}
""", encoding='utf-8')
    (pacote / 'logger.py').write_text("import logging\n\nPySparkLogger = logging\n")
    sys.path.insert(0, pasta)
    from pyspark.sql import SparkSession

    sessao = SparkSession.builder
    executar.rodar('from ailab import spark\nx = 1')
    assert sessao.iniciou == 0
    endereco = 'catalogo.esquema.vendas'
    colunas = {'nomes': ['dia', 'valor', 'outro', 'quantidade'],
               'tipos': ['DATE', 'DECIMAL(10,2)', 'DOUBLE', 'BIGINT'],
               'valores': [['2026-01-01', None], ['1.25', None], [2.5, None], ['3', None]]}
    codigo = f"""from ailab import spark as mesmo
assert mesmo is spark
df = spark.table({endereco!r})
df.show()
spark.sql("SELECT '{endereco}' FROM {endereco} -- {endereco}")
spark.sql("SELECT * FROM {endereco.upper()}")"""
    saida = io.StringIO()
    with patch.object(executar, 'consultar', return_value=colunas) as consulta, contextlib.redirect_stdout(saida):
        feito = executar.rodar(codigo, [endereco, 'catalogo.esquema.outra'])
    assert saida.getvalue() == 'amostra\n'
    assert [c.args for c in consulta.call_args_list] == [('SELECT * FROM ' + endereco,)] * 2
    visao, dados = next(iter(sessao.visoes.items()))
    assert len(sessao.visoes) == 1
    assert sessao.consultas == [f"SELECT '{endereco}' FROM {visao} -- {endereco}", f"SELECT * FROM {visao}"]
    assert dados.dados == [(date(2026, 1, 1), 1.25, 2.5, 3), (None, None, None, None)]
    assert [c['tipo'] for c in feito['colunas']] == ['DATE', 'DOUBLE', 'DOUBLE', 'BIGINT']
    assert feito['linhas'] == [['2026-01-01', 1.25, 2.5, 3], [None, None, None, None]]
    assert not feito['cortado']
    assert sessao.opcoes == {
        'spark.ui.enabled': 'false', 'spark.driver.memory': '1g',
        'spark.sql.shuffle.partitions': '2', 'spark.sql.session.timeZone': 'UTC',
        'spark.sql.execution.arrow.pyspark.enabled': 'true',
    }
    feito = executar.rodar('spark.range(1200)')
    assert feito['cortado'] and len(feito['linhas']) == 1000 and feito['linhas'][-1] == [999]
    assert executar.rodar('spark.falhar()')['erro'] == 'Linha 1: Mensagem útil'
