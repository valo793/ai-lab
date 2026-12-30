#!/usr/bin/env python3
"""Copia uma fonte para o serviço de dados do AI Lab, sem nunca escrever nela.

Uso: coletor.py configuracao.json [--conferir]

A configuração diz onde está o serviço, a chave de envio e como chegar às fontes. O pacote diz quais
tabelas copiar: só as colunas escritas nele saem da fonte. Com --conferir, lê tudo e mostra quantas
linhas viriam de cada tabela, sem enviar nada. Só usa a biblioteca padrão do Python.
"""

import gzip
import json
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
from pathlib import Path

NOME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
PRAZO = 60


class Falha(Exception):
    pass


def do_postgres(conexao, consultas, parametros):
    """Um único SELECT lê todas as tabelas, então elas são do mesmo instante."""
    partes = ", ".join(
        f"'{chave}', (SELECT coalesce(json_agg(linha), '[]'::json) FROM ({sql}) AS linha)" for chave, sql in consultas.items()
    )
    comando = [*conexao["comando"], "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1"]
    for nome, valor in parametros.items():
        if not NOME.match(nome):
            raise Falha(f"parâmetro com nome inválido: {nome}")
        comando += ["-v", f"{nome}={valor}"]
    # A transação de leitura faz o próprio banco recusar qualquer escrita.
    roteiro = f"BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;\nSET LOCAL statement_timeout = '30s';\nSELECT json_build_object({partes});\nROLLBACK;\n"
    try:
        saida = subprocess.run(comando, input=roteiro, capture_output=True, encoding="utf-8", timeout=PRAZO, check=False)
    except (OSError, subprocess.TimeoutExpired) as erro:
        raise Falha(f"o banco não respondeu ({type(erro).__name__})") from None
    if saida.returncode:
        raise Falha("o banco recusou a leitura: " + saida.stderr.strip()[:500])
    return json.loads(saida.stdout)


def do_sqlite(conexao, consultas, _parametros):
    """Lê uma cópia: abrir o original poderia criar arquivos ao lado dele e atrapalhar o dono."""
    origem = Path(conexao["arquivo"])
    if not origem.is_file():
        raise Falha(f"não achei {origem.name}")
    with tempfile.TemporaryDirectory(prefix="coletor-") as pasta:
        copia = Path(pasta) / "copia.sqlite"
        shutil.copyfile(origem, copia)
        diario = Path(f"{origem}-wal")
        if diario.is_file():
            shutil.copyfile(diario, f"{copia}-wal")
        banco = sqlite3.connect(copia)
        try:
            banco.row_factory = sqlite3.Row
            return {chave: [dict(linha) for linha in banco.execute(sql)] for chave, sql in consultas.items()}
        except sqlite3.Error as erro:
            raise Falha(f"não consegui ler {origem.name}: {erro}") from None
        finally:
            banco.close()


TIPOS = {"postgres": do_postgres, "sqlite": do_sqlite}


def montar(pacote, conexoes, parametros):
    consultas = {}
    for camada in pacote["camadas"]:
        if camada["conexao"] not in conexoes:
            raise Falha(f"a configuração não tem a conexão {camada['conexao']}")
        for nome, tabela in camada["tabelas"].items():
            consultas.setdefault(camada["conexao"], {})[f"{camada['id']}.{nome}"] = tabela["consulta"]
    linhas = {}
    for nome, desta in consultas.items():
        linhas |= TIPOS[conexoes[nome]["tipo"]](conexoes[nome], desta, parametros)
    # O serviço recebe a descrição das tabelas, não como a fonte é por dentro.
    camadas = [
        {chave: valor for chave, valor in camada.items() if chave != "conexao"}
        | {"tabelas": {nome: {k: v for k, v in tabela.items() if k != "consulta"} for nome, tabela in camada["tabelas"].items()}}
        for camada in pacote["camadas"]
    ]
    return {"fonte": pacote | {"camadas": camadas}, "linhas": linhas}


def enviar(destino, chave, conteudo):
    corpo = gzip.compress(json.dumps(conteudo, ensure_ascii=False).encode("utf-8"), mtime=0)
    pedido = urllib.request.Request(destino.rstrip("/") + "/v1/fontes", data=corpo, method="PUT")
    pedido.add_header("Authorization", "Bearer " + chave)
    pedido.add_header("Content-Type", "application/json")
    pedido.add_header("Content-Encoding", "gzip")
    try:
        # Sem proxy: o destino é local e a chave não pode passar por outro programa.
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(pedido, timeout=PRAZO) as resposta:
            return json.load(resposta)
    except urllib.error.HTTPError as erro:
        try:
            motivo = json.load(erro)["erro"]["mensagem"]
        except (ValueError, KeyError, TypeError):
            motivo = f"HTTP {erro.code}"
        raise Falha(f"o serviço de dados recusou: {motivo}") from None
    except OSError as erro:
        raise Falha(f"o serviço de dados não respondeu ({type(erro).__name__})") from None


def ler_json(caminho):
    return json.loads(caminho.read_text(encoding="utf-8"))


def main(argumentos):
    conferir = "--conferir" in argumentos
    caminhos = [Path(item) for item in argumentos if item != "--conferir"]
    if len(caminhos) != 1:
        print(__doc__, file=sys.stderr)
        return 2
    try:
        configuracao = ler_json(caminhos[0])
        pasta = caminhos[0].parent
        pacote = ler_json(pasta / configuracao["pacote"])
        conteudo = montar(pacote, configuracao["conexoes"], configuracao.get("parametros", {}))
        if conferir:
            for chave, itens in conteudo["linhas"].items():
                print(f"{chave}: {len(itens)} linhas")
            return 0
        resultado = enviar(configuracao["destino"], (pasta / configuracao["chave"]).read_text(encoding="utf-8").strip(), conteudo)
        # O registro mostra só contagens, nunca os dados.
        print(f"coletor: {pacote['id']} {'atualizada' if resultado['mudou'] else 'sem mudança'}, {sum(resultado['linhas'].values())} linhas")
        return 0
    except Falha as erro:
        print(f"coletor: {erro}", file=sys.stderr)
    except (OSError, ValueError, KeyError) as erro:
        print(f"coletor: configuração inválida ({type(erro).__name__}: {erro})", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
