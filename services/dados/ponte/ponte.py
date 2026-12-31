#!/usr/bin/env python3
"""Liga uma fonte ao serviço de dados do AI Lab, sem nunca escrever nela.

Uso: ponte.py configuracao.json [--conferir]

Fica ligada, esperando o serviço pedir. A cada pedido, lê a fonte e entrega. A configuração diz onde
está o serviço, a chave de envio e como chegar às fontes. O pacote diz quais tabelas ler: só as
colunas escritas nele ficam no serviço. Com --conferir, lê tudo uma vez e mostra quanto viria de cada
tabela, sem enviar nada. Só usa a biblioteca padrão do Python.
"""

import base64
import gzip
import heapq
import http.client
import json
import os
import re
import shutil
import signal
import sqlite3
import stat
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path

NOME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
PRAZO = 60
LIMITE = 40 * 1024 * 1024
LIMITE_ARQUIVO = 10 * 1024 * 1024
LIMITE_LISTA = 1000


class Falha(Exception):
    pass


def do_postgres(conexao, tabelas, parametros):
    """Um único SELECT lê todas as tabelas, então elas são do mesmo instante."""
    partes = ", ".join(
        f"'{chave}', (SELECT coalesce(json_agg(linha), '[]'::json) FROM ({tabela['consulta']}) AS linha)" for chave, tabela in tabelas.items()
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


def do_sqlite(conexao, tabelas, _parametros):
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
            return {chave: [dict(linha) for linha in banco.execute(tabela["consulta"])] for chave, tabela in tabelas.items()}
        except sqlite3.Error as erro:
            raise Falha(f"não consegui ler {origem.name}: {erro}") from None
        finally:
            banco.close()


def do_arquivos(conexao, tabelas, _parametros):
    """Manda os arquivos como estão. Quem os abre é o serviço, com a consulta da tabela."""
    raiz = Path(conexao["pasta"]).resolve()
    if not raiz.is_dir():
        raise Falha(f"não achei a pasta {raiz.name}")

    def ler(tabela):
        formato = Path(tabela["arquivos"]).suffix.lstrip(".")
        conteudos = []
        for caminho in sorted(raiz.glob(tabela["arquivos"])):
            if "menos" in tabela and caminho.match(tabela["menos"]):
                continue
            # Um atalho não pode levar a leitura para fora da pasta.
            if caminho.is_file() and caminho.resolve().is_relative_to(raiz):
                conteudos.append(caminho.read_bytes())
        return {"formato": formato, "arquivos": conteudos}

    def ler_todas():
        return {chave: ler(tabela) for chave, tabela in tabelas.items()}

    try:
        lidas = ler_todas()
    except FileNotFoundError:
        # A automação trocou um arquivo no meio da leitura: a lista de agora já é a nova.
        lidas = ler_todas()
    if sum(len(conteudo) for lida in lidas.values() for conteudo in lida["arquivos"]) > LIMITE:
        raise Falha(f"os arquivos de {raiz.name} passam de {LIMITE // 1024 // 1024} MB")
    return {chave: lida | {"arquivos": [base64.b64encode(c).decode() for c in lida["arquivos"]]} for chave, lida in lidas.items()}


class CaminhoInvalido(Falha):
    pass


def resolver(raiz, caminho):
    if caminho.startswith("/") or any(c in caminho for c in "\\:\0") or ".." in caminho.split("/"):
        raise CaminhoInvalido()
    alvo = (raiz / caminho).resolve(strict=True)
    if not alvo.is_relative_to(raiz):
        raise CaminhoInvalido()
    estado = alvo.stat()
    if not (stat.S_ISREG(estado.st_mode) or stat.S_ISDIR(estado.st_mode)):
        raise CaminhoInvalido()
    return alvo, estado


def metadados(nome, estado):
    return {"nome": nome, "tamanho": estado.st_size,
            "alterado_em": datetime.fromtimestamp(estado.st_mtime, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")}


def listar(raiz):
    """Todos os arquivos da etapa, dos mais novos para os mais antigos. Subpastas costumam ser só códigos."""
    def itens():
        for pasta, _, nomes in os.walk(raiz):
            for nome in nomes:
                caminho = (Path(pasta) / nome).relative_to(raiz).as_posix()
                try:
                    _, estado = resolver(raiz, caminho)
                except (CaminhoInvalido, OSError, RuntimeError):
                    continue
                if stat.S_ISREG(estado.st_mode):
                    yield -estado.st_mtime_ns, caminho, metadados(nome, estado)

    primeiros = heapq.nsmallest(LIMITE_LISTA + 1, itens())
    return {"pasta": str(raiz), "itens": [{"caminho": caminho, **dados} for _, caminho, dados in primeiros[:LIMITE_LISTA]], "cortado": len(primeiros) > LIMITE_LISTA}


def abrir(raiz, caminho, alvo, estado):
    nome = Path(caminho).name
    if estado.st_size > LIMITE_ARQUIVO:
        return {**metadados(nome, estado), "grande": True}
    modo = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_BINARY", 0)
    with os.fdopen(os.open(alvo, modo), "rb") as arquivo:
        atual = os.fstat(arquivo.fileno())
        destino, confirmado = resolver(raiz, caminho)
        if destino != alvo or not stat.S_ISREG(atual.st_mode) or not os.path.samestat(atual, confirmado):
            raise CaminhoInvalido()
        if atual.st_size > LIMITE_ARQUIVO:
            return {**metadados(nome, atual), "grande": True}
        conteudo = arquivo.read(LIMITE_ARQUIVO + 1)
        atual = os.fstat(arquivo.fileno())
    if len(conteudo) > LIMITE_ARQUIVO or atual.st_size > LIMITE_ARQUIVO:
        return {**metadados(nome, atual), "grande": True}
    return {**metadados(nome, atual), "base64": base64.b64encode(conteudo).decode()}


def atender(pacote, conexoes, pedido):
    try:
        etapa = next(etapa for etapa in pacote.get("pipeline", {}).get("etapas", []) if etapa["id"] == pedido["etapa"])
        conexao = conexoes[etapa["conexao"]]
        if conexao["tipo"] != "arquivos":
            raise Falha()
        raiz, estado = resolver(Path(conexao["pasta"]).resolve(strict=True), etapa["pasta"])
        if not stat.S_ISDIR(estado.st_mode):
            raise Falha()
        if pedido["acao"] == "listar":
            return listar(raiz)
        caminho = pedido["caminho"]
        alvo, estado = resolver(raiz, caminho)
        if pedido["acao"] == "abrir" and stat.S_ISREG(estado.st_mode):
            return abrir(raiz, caminho, alvo, estado)
        return {"erro": "caminho_invalido"}
    except CaminhoInvalido:
        return {"erro": "caminho_invalido"}
    except (FileNotFoundError, NotADirectoryError):
        return {"erro": "arquivo_ausente"}
    except (Falha, OSError, RuntimeError, StopIteration, ValueError, KeyError, TypeError):
        return {"erro": "arquivo_falhou"}


TIPOS = {"postgres": do_postgres, "sqlite": do_sqlite, "arquivos": do_arquivos}


def montar(pacote, conexoes, parametros):
    por_conexao = {}
    camadas = []
    for camada in pacote["camadas"]:
        conexao = camada["conexao"]
        if conexao not in conexoes:
            raise Falha(f"a configuração não tem a conexão {conexao}")
        por_conexao.setdefault(conexao, {}).update({f"{camada['id']}.{nome}": tabela for nome, tabela in camada["tabelas"].items()})
        # O serviço recebe a descrição das tabelas, não como a fonte é por dentro. A consulta só vai quando é ele que abre os arquivos.
        fora = {"arquivos", "menos"} if conexoes[conexao]["tipo"] == "arquivos" else {"consulta"}
        tabelas = {nome: {k: v for k, v in tabela.items() if k not in fora} for nome, tabela in camada["tabelas"].items()}
        camadas.append({k: v for k, v in camada.items() if k != "conexao"} | {"tabelas": tabelas})
    linhas = {}
    with ThreadPoolExecutor() as juntas:
        for lidas in juntas.map(lambda item: TIPOS[conexoes[item[0]]["tipo"]](conexoes[item[0]], item[1], parametros), por_conexao.items()):
            linhas |= lidas
    fonte = pacote | {"camadas": camadas}
    if "pipeline" in pacote:
        pipeline = pacote["pipeline"]
        fonte["pipeline"] = pipeline | {"etapas": [{k: v for k, v in etapa.items() if k not in {"conexao", "pasta"}} for etapa in pipeline["etapas"]]}
    return {"fonte": fonte, "linhas": linhas}


class SemServico(Falha):
    """O serviço não está no ar, ou a versão dele ainda não conhece a ponte."""


def chamar(configuracao, chave, caminho, corpo=None):
    if corpo is not None:
        corpo = gzip.compress(json.dumps(corpo, ensure_ascii=False).encode("utf-8"), compresslevel=1, mtime=0)
    pedido = urllib.request.Request(configuracao["destino"].rstrip("/") + caminho, data=corpo, method="GET" if corpo is None else "PUT")
    pedido.add_header("Authorization", "Bearer " + chave)
    if corpo is not None:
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
        raise (Falha if corpo else SemServico)(f"o serviço de dados recusou: {motivo}") from None
    except (OSError, http.client.HTTPException, ValueError) as erro:
        raise SemServico(f"o serviço de dados não respondeu ({type(erro).__name__})") from None


def ligar(configuracao, chave, pacote, ler):
    """Espera, lê e entrega, para sempre. Uma falha nunca derruba a ponte, e o registro nunca mostra os dados."""
    pausa, avisado = 0, None
    rota = f"/v1/ponte/{pacote['id']}"
    while True:
        try:
            pedido = chamar(configuracao, chave, rota)
            if avisado is not False:
                print("ponte: ligada ao serviço de dados", flush=True)
            pausa, avisado = 0, False
            if pedido["ler"]:
                resultado = chamar(configuracao, chave, "/v1/fontes", ler())
                if resultado["mudou"]:
                    print(f"ponte: {pacote['id']} mudou", flush=True)
            elif "pedido" in pedido:
                arquivo = pedido["pedido"]
                if not re.fullmatch(r"[a-f0-9-]+", arquivo["id"]):
                    raise Falha("pedido de arquivo inválido")
                resultado = atender(pacote, configuracao["conexoes"], arquivo)
                chamar(configuracao, chave, f"{rota}/{arquivo['id']}", resultado)
        except SemServico as erro:
            if avisado != str(erro):
                print(f"ponte: {erro}; vou continuar tentando", file=sys.stderr, flush=True)
            avisado = str(erro)
            pausa = min(max(pausa * 2, 5), 60)
            time.sleep(pausa)
        except Falha as erro:
            print(f"ponte: {erro}", file=sys.stderr, flush=True)
        except Exception as erro:  # noqa: BLE001 - o texto do erro pode trazer dados da fonte
            print(f"ponte: a leitura falhou ({type(erro).__name__})", file=sys.stderr, flush=True)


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

        def ler():
            return montar(pacote, configuracao["conexoes"], configuracao.get("parametros", {}))

        if conferir:
            for chave, itens in ler()["linhas"].items():
                print(f"{chave}: {len(itens)} linhas" if isinstance(itens, list) else f"{chave}: {len(itens['arquivos'])} arquivos")
            return 0
        chave = (pasta / configuracao["chave"]).read_text(encoding="utf-8").strip()
        signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
        ligar(configuracao, chave, pacote, ler)
    except Falha as erro:
        print(f"ponte: {erro}", file=sys.stderr)
    except (OSError, ValueError, KeyError) as erro:
        print(f"ponte: configuração inválida ({type(erro).__name__}: {erro})", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
