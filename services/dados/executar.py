"""Roda um código Python e devolve o que ele mostrou e o valor da última linha.

Conversa em linhas de JSON com quem o abriu: recebe o código, pede as tabelas e entrega o resultado.
Não usa rede nem senha. O isolamento do código é de quem abre este processo.
"""
import ast
import io
import json
import math
import os
import sys
import traceback
import types

LINHAS, TAMANHO, TEXTO, SAIDA = 1000, 1_500_000, 200, 100_000
ARQUIVO = '<arquivo>'

# O código da pessoa fica sem a entrada e a saída do processo: elas são só desta conversa.
recebe = os.fdopen(os.dup(0), encoding='utf-8')
envia = os.fdopen(os.dup(1), 'w', encoding='utf-8', newline='\n')
nada = os.open(os.devnull, os.O_RDWR)
os.dup2(nada, 0)
os.dup2(nada, 1)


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


def sql(consulta):
    """Roda uma consulta de leitura e devolve um DataFrame."""
    enviar({'consulta': consulta})
    resposta = json.loads(recebe.readline())
    if 'erro' in resposta:
        raise Erro(resposta['erro'])
    tabela = pd.DataFrame(dict(enumerate(map(coluna, resposta['tipos'], resposta['valores']))))
    tabela.columns = resposta['nomes']
    return tabela


def tabela(nome):
    """Lê uma tabela inteira pelo nome completo, como catalogo.esquema.tabela."""
    if not isinstance(nome, str) or not all(parte.isidentifier() for parte in nome.split('.')):
        raise Erro('Use o nome completo da tabela, como catalogo.esquema.tabela.')
    return sql('SELECT * FROM ' + nome)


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


def em_tabela(valor):
    """As colunas e linhas de um DataFrame ou de uma Series."""
    if isinstance(valor, pd.Series):
        valor = valor.to_frame('valor' if valor.name is None else valor.name)
    # Um número de linha sem nome não diz nada a quem lê; um índice com nome é um dado.
    if any(valor.index.names) or not pd.api.types.is_integer_dtype(valor.index):
        valor = valor.reset_index(names=[nome or 'indice' for nome in valor.index.names])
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
        colunas.append({'nome': '_'.join(map(str, nome)).strip('_') if isinstance(nome, tuple) else str(nome), 'tipo': tipo})
        dados.append([celula(item, dia) for item in serie])
    linhas, tamanho = [], 0
    for linha in zip(*dados):
        tamanho += len(json.dumps(linha, ensure_ascii=False).encode())
        if tamanho > TAMANHO:
            break
        linhas.append(linha)
    return {'colunas': colunas, 'linhas': linhas, 'cortado': len(linhas) < len(valor)}


def explicar(erro):
    if isinstance(erro, SyntaxError) and erro.filename == ARQUIVO:
        return f'Linha {erro.lineno}: {erro.msg}'
    onde = [quadro.lineno for quadro in traceback.extract_tb(erro.__traceback__) if quadro.filename == ARQUIVO]
    texto = str(erro) if isinstance(erro, Erro) else f'{type(erro).__name__}: {erro}'
    return (f'Linha {onde[-1]}: ' if onde else '') + texto[:2000]


def rodar(codigo):
    resultado = {'colunas': [], 'linhas': [], 'cortado': False}
    try:
        arvore = ast.parse(codigo, ARQUIVO)
        ultima = arvore.body.pop() if arvore.body and isinstance(arvore.body[-1], ast.Expr) else None
        nomes = {'__name__': '__main__'}
        exec(compile(arvore, ARQUIVO, 'exec'), nomes)
        valor = eval(compile(ast.Expression(ultima.value), ARQUIVO, 'eval'), nomes) if ultima else None
        if isinstance(valor, (pd.DataFrame, pd.Series)):
            resultado = em_tabela(valor)
        elif valor is not None:
            print(valor)
    except BaseException as erro:  # sys.exit() e KeyboardInterrupt também voltam como resposta
        resultado['erro'] = explicar(erro)
    return resultado


pedido = json.loads(recebe.readline())
mostrado = sys.stdout = sys.stderr = Saida()
import pandas as pd  # noqa: E402 — depois do pedido, para o erro de instalação voltar como resposta

sys.modules['ailab'] = types.ModuleType('ailab', 'Leitura das tabelas do AI Lab.')
sys.modules['ailab'].__dict__.update(tabela=tabela, sql=sql, Erro=Erro)
enviar({'fim': {**rodar(pedido['codigo']), 'saida': mostrado.getvalue()}})
