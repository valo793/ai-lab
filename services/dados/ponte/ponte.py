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
import io
import json
import os
import re
import shutil
import signal
import sqlite3
import stat
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from threading import Thread, Timer

NOME = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
PRAZO = 60
LIMITE = 40 * 1024 * 1024
LIMITE_ARQUIVO = 10 * 1024 * 1024
LIMITE_LISTA = 1000
LIMITE_CODIGO = 1024 * 1024
LIMITE_LINHA_PYTHON = 8 * 1024 * 1024
LIMITE_GRAVACAO_PYTHON = 36 * 1024 * 1024
UNIDADE = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9_.@-]*$")
# Como o systemd marca o fim de uma execução (journalctl --catalog).
TERMINOU, SAIU = "39f53479d3a045ac8e11786248231fbf", "98e322203f7a4ed290d09fe03c09fe15"
FALHOU = {"be02cf6855d2428ba40df7e9d022f03d", "d9b373ed55a64feb8242e02dbe79a49c"}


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


def rodar_comando(comando):
    try:
        saida = subprocess.run(comando, stdin=subprocess.DEVNULL, capture_output=True, timeout=10, check=False)
    except (OSError, subprocess.TimeoutExpired):
        raise Falha() from None
    if saida.returncode:
        raise Falha()
    return saida.stdout


def iso(microssegundos):
    return datetime.fromtimestamp(int(microssegundos) / 1e6, timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def montar_execucoes(diario, estado, agenda, avisos):
    """Junta o que o systemd registrou de cada execução. Recebe a saída de journalctl, systemctl show e list-timers."""
    servico, timer = (dict(linha.split("=", 1) for linha in bloco.splitlines()) for bloco in estado.strip().split("\n\n"))
    rodando = servico["InvocationID"] if servico["ActiveState"] in {"activating", "active", "deactivating"} else None
    execucoes = {}
    for linha in diario.splitlines():
        item = json.loads(linha)
        do_systemd = item.get("INVOCATION_ID")
        chave = do_systemd or item.get("_SYSTEMD_INVOCATION_ID")
        if not chave:
            continue
        quando = item["__REALTIME_TIMESTAMP"]
        execucao = execucoes.setdefault(chave, {"id": chave, "inicio": quando, "fim": quando, "situacao": None, "codigo": None, "registro": []})
        execucao["fim"] = quando
        marca = item.get("MESSAGE_ID")
        if marca == TERMINOU:
            execucao["situacao"] = "certo"
        elif marca in FALHOU:
            execucao["situacao"] = "falhou"
        elif marca == SAIU and str(item.get("EXIT_STATUS", "")).isdigit():
            execucao["codigo"] = int(item["EXIT_STATUS"])
        texto = item.get("MESSAGE")
        if isinstance(texto, list):
            texto = bytes(texto).decode("utf-8", "replace")
        if not do_systemd and texto and len(execucao["registro"]) < 200:
            execucao["registro"].append({"quando": iso(quando), "texto": texto[:2000]})
    if rodando and rodando not in execucoes:
        agora = time.time() * 1e6
        execucoes[rodando] = {"id": rodando, "inicio": agora, "fim": agora, "situacao": None, "codigo": None, "registro": []}
    itens = []
    for execucao in sorted(execucoes.values(), key=lambda item: int(item["inicio"]), reverse=True)[:200]:
        situacao = "rodando" if execucao["id"] == rodando else execucao["situacao"] or "falhou"
        motivo = avisos.get(str(execucao["codigo"])) if situacao == "falhou" else None
        if motivo:
            situacao = "aviso"
        itens.append(execucao | {"situacao": situacao, "motivo": motivo, "inicio": iso(execucao["inicio"]), "fim": None if situacao == "rodando" else iso(execucao["fim"])})
    proxima = next((item.get("next") for item in json.loads(agenda)), None)
    return {"agenda": {"ligada": timer["ActiveState"] == "active", "proxima": iso(proxima) if proxima else None}, "itens": itens}


def unidade(conexoes, execucoes):
    conexao = conexoes[execucoes["conexao"]]
    if conexao["tipo"] != "systemd" or not UNIDADE.match(conexao["unidade"]):
        raise Falha()
    return conexao["unidade"], conexao.get("rodar") is True


def ver_execucoes(nome, avisos):
    diario = rodar_comando(["journalctl", "-u", f"{nome}.service", "--since=-7d", "-o", "json", "--no-pager",
                            "--output-fields=MESSAGE,MESSAGE_ID,INVOCATION_ID,_SYSTEMD_INVOCATION_ID,EXIT_STATUS"])
    estado = rodar_comando(["systemctl", "show", f"{nome}.service", f"{nome}.timer", "-p", "Id,ActiveState,InvocationID", "--no-pager"])
    agenda = rodar_comando(["systemctl", "list-timers", f"{nome}.timer", "--all", "-o", "json", "--no-pager"])
    return montar_execucoes(diario.decode("utf-8", "replace"), estado.decode(), agenda.decode(), avisos)


def ler_codigo(conexao, nomes):
    """O comando escreve um tar. Ele é aberto na memória, e só saem dali os arquivos que o pacote declara."""
    if conexao["tipo"] != "codigo":
        raise Falha()
    achados = {}
    with tarfile.open(fileobj=io.BytesIO(rodar_comando(conexao["comando"]))) as pacote:
        for item in pacote:
            nome = item.name.removeprefix("./")
            if nome in nomes and item.isreg() and item.size <= LIMITE_CODIGO:
                achados[nome] = pacote.extractfile(item).read().decode("utf-8", "replace")
    return {"arquivos": [{"nome": nome, "texto": achados[nome]} for nome in nomes if nome in achados]}


def atender(pacote, conexoes, pedido):
    try:
        pipeline = pacote.get("pipeline", {})
        if pedido["acao"] in {"execucoes", "rodar"}:
            nome, pode_rodar = unidade(conexoes, pipeline["execucoes"])
            if pedido["acao"] == "execucoes":
                return ver_execucoes(nome, pipeline["execucoes"].get("avisos", {}))
            if not pode_rodar:
                raise Falha()
            rodar_comando(["systemctl", "start", "--no-block", f"{nome}.service"])
            return {"pedido": True}
        etapa = next(etapa for etapa in pipeline.get("etapas", []) if etapa["id"] == pedido["etapa"])
        if pedido["acao"] == "codigo":
            return ler_codigo(conexoes[etapa["codigo"]["conexao"]], etapa["codigo"]["arquivos"])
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
    except (Falha, OSError, RuntimeError, StopIteration, ValueError, KeyError, TypeError, tarfile.TarError):
        return {"erro": "arquivo_falhou"}


TIPOS = {"postgres": do_postgres, "sqlite": do_sqlite, "arquivos": do_arquivos}


def descrever_pipeline(pipeline, conexoes):
    """O serviço recebe o que existe para ver, não onde fica nem como se chega lá."""
    etapas = []
    for etapa in pipeline["etapas"]:
        publica = {k: v for k, v in etapa.items() if k not in {"conexao", "pasta", "codigo"}}
        publica["tem_arquivos"] = "pasta" in etapa
        publica["codigo"] = etapa.get("codigo", {}).get("arquivos", [])
        etapas.append(publica)
    descrita = pipeline | {"etapas": etapas}
    if "execucoes" in pipeline:
        execucoes = pipeline["execucoes"]
        descrita["execucoes"] = {k: v for k, v in execucoes.items() if k == "novidades"} | {"pode_rodar": unidade(conexoes, execucoes)[1]}
    return descrita


def montar(pacote, conexoes, parametros, python=None):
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
    fonte.pop("python", None)
    if python is not None:
        fonte["python"] = True
    if "pipeline" in pacote:
        fonte["pipeline"] = descrever_pipeline(pacote["pipeline"], conexoes)
    return {"fonte": fonte, "linhas": linhas}


class SemServico(Falha):
    """O serviço não está no ar, ou a versão dele ainda não conhece a ponte."""


def chamar(configuracao, chave, caminho, corpo=None, prazo=PRAZO):
    if corpo is not None:
        corpo = gzip.compress(json.dumps(corpo, ensure_ascii=False).encode("utf-8"), compresslevel=1, mtime=0)
    pedido = urllib.request.Request(configuracao["destino"].rstrip("/") + caminho, data=corpo, method="GET" if corpo is None else "PUT")
    pedido.add_header("Authorization", "Bearer " + chave)
    if corpo is not None:
        pedido.add_header("Content-Type", "application/json")
        pedido.add_header("Content-Encoding", "gzip")
    try:
        # Sem proxy: o destino é local e a chave não pode passar por outro programa.
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(pedido, timeout=prazo) as resposta:
            return json.load(resposta)
    except urllib.error.HTTPError as erro:
        try:
            motivo = json.load(erro)["erro"]["mensagem"]
        except (ValueError, KeyError, TypeError):
            motivo = f"HTTP {erro.code}"
        raise (Falha if corpo else SemServico)(f"o serviço de dados recusou: {motivo}") from None
    except (OSError, http.client.HTTPException, ValueError) as erro:
        raise SemServico(f"o serviço de dados não respondeu ({type(erro).__name__})") from None


def rodar_python(configuracao, chave, rota, pedido):
    resultado = {"erro": "python_falhou"}
    prazo = None
    try:
        python = configuracao["python"]
        prazo = time.monotonic() + python.get("prazo", 120)
        with subprocess.Popen(python["comando"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL) as processo:
            relogio = Timer(max(0, prazo - time.monotonic()), processo.kill)
            relogio.start()
            try:
                def enviar(mensagem):
                    processo.stdin.write(json.dumps(mensagem, ensure_ascii=False).encode("utf-8") + b"\n")
                    processo.stdin.flush()

                gravar = pedido.get("gravar") is True
                limite = LIMITE_GRAVACAO_PYTHON if gravar else LIMITE_LINHA_PYTHON
                entrada = {"codigo": pedido["codigo"], "tabelas": pedido["tabelas"]}
                if gravar:
                    entrada["gravar"] = True
                enviar(entrada)
                while linha := processo.stdout.readline(limite + 1):
                    if len(linha) > limite or not linha.endswith(b"\n"):
                        break
                    mensagem = json.loads(linha)
                    if "fim" in mensagem:
                        resultado = {"fim": mensagem["fim"]}
                        break
                    restante = prazo - time.monotonic()
                    if restante <= 0:
                        break
                    consulta = {"consulta": mensagem["consulta"]}
                    enviar(chamar(configuracao, chave, rota + "/consulta", consulta, prazo=restante))
                else:
                    if processo.wait(timeout=0.1) == 124:
                        resultado = {"erro": "demorou"}
            finally:
                relogio.cancel()
                processo.kill()
    except Exception:  # noqa: BLE001 - o erro pode trazer código ou dados
        pass
    if prazo is not None and time.monotonic() >= prazo:
        resultado = {"erro": "demorou"}
    try:
        chamar(configuracao, chave, rota, resultado)
    except Exception:  # noqa: BLE001 - o erro pode trazer código ou dados
        print("ponte: não consegui entregar o resultado do Python", file=sys.stderr, flush=True)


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
                destino = f"{rota}/{arquivo['id']}"
                if arquivo["acao"] == "python":
                    Thread(target=rodar_python, args=(configuracao, chave, destino, arquivo), daemon=True).start()
                else:
                    resultado = atender(pacote, configuracao["conexoes"], arquivo)
                    chamar(configuracao, chave, destino, resultado)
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
        python = configuracao.get("python")
        if "python" in configuracao:
            comando = python.get("comando") if isinstance(python, dict) else None
            if (not isinstance(comando, list) or not comando or not comando[0]
                    or not all(isinstance(arg, str) for arg in comando)):
                raise Falha("python.comando precisa ser uma lista de argumentos")
            prazo = python.get("prazo", 120)
            if type(prazo) not in (int, float) or not 0 < prazo < float("inf"):
                raise Falha("python.prazo precisa ser um número positivo")
        pasta = caminhos[0].parent
        pacote = ler_json(pasta / configuracao["pacote"])

        def ler():
            return montar(pacote, configuracao["conexoes"], configuracao.get("parametros", {}), python)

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
