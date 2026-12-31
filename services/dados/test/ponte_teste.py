"""A parte da ponte que conversa com o systemd, sem precisar de um. Quem roda é ponte.test.mjs."""

import io
import json
import sys
import tarfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).parent.parent / "ponte"))
import ponte  # noqa: E402

INICIO = "7d4958e842da4a758f6c1cdc7b36dcc5"


def linha(execucao, segundo, texto, marca=None, **mais):
    dono = {"INVOCATION_ID": execucao, "MESSAGE_ID": marca} if marca else {"_SYSTEMD_INVOCATION_ID": execucao}
    return json.dumps({"__REALTIME_TIMESTAMP": str(1_798_729_200_000_000 + segundo * 1_000_000), "MESSAGE": texto, **dono, **mais})


def execucoes(*linhas, ativo="inactive", atual="x", agenda='[{"next": 1798731018000000}]'):
    estado = f"Id=carga.service\nActiveState={ativo}\nInvocationID={atual}\n\nId=carga.timer\nActiveState=active\nInvocationID=t\n"
    return ponte.montar_execucoes("\n".join(linhas), estado, agenda, {"4": "Algo ficou para trás"})


class Execucoes(unittest.TestCase):
    def test_situacoes(self):
        lido = execucoes(
            linha("certa", 0, "Starting", INICIO), linha("certa", 1, "concluído"), linha("certa", 2, "Finished", ponte.TERMINOU),
            linha("aviso", 10, "Starting", INICIO), linha("aviso", 11, list("atenção".encode())),
            linha("aviso", 12, "exited", ponte.SAIU, EXIT_STATUS="4"), linha("aviso", 12, "Failed", "d9b373ed55a64feb8242e02dbe79a49c"),
            linha("falha", 20, "Starting", INICIO), linha("falha", 21, "exited", ponte.SAIU, EXIT_STATUS="1"),
            linha("falha", 21, "Failed", "be02cf6855d2428ba40df7e9d022f03d"),
            linha("cortada", 30, "Starting", INICIO), linha("cortada", 31, None),
            linha("agora", 40, "Starting", INICIO), ativo="activating", atual="agora")
        self.assertEqual([(i["id"], i["situacao"], i["codigo"]) for i in lido["itens"]],
                         [("agora", "rodando", None), ("cortada", "falhou", None), ("falha", "falhou", 1), ("aviso", "aviso", 4), ("certa", "certo", None)])
        self.assertEqual([i["motivo"] for i in lido["itens"]], [None, None, None, "Algo ficou para trás", None])
        self.assertEqual((lido["itens"][0]["fim"], lido["itens"][4]["inicio"], lido["itens"][4]["fim"]), (None, "2026-12-31T15:00:00.000Z", "2026-12-31T15:00:02.000Z"))
        self.assertEqual([[r["texto"] for r in i["registro"]] for i in lido["itens"]], [[], [], [], ["atenção"], ["concluído"]])
        self.assertEqual(lido["agenda"], {"ligada": True, "proxima": "2026-12-31T15:30:18.000Z"})

    def test_rodando_antes_do_primeiro_registro_e_sem_agenda(self):
        lido = execucoes(ativo="activating", atual="nova", agenda="[]")
        self.assertEqual([(i["id"], i["situacao"]) for i in lido["itens"]], [("nova", "rodando")])
        self.assertIsNone(lido["agenda"]["proxima"])


class Pedidos(unittest.TestCase):
    def pedir(self, acao, conexao, **mais):
        pacote = {"pipeline": {"execucoes": {"conexao": "c"}, "etapas": [{"id": "bronze", "codigo": {"conexao": "c", "arquivos": ["b.py", "a/a.py", "link.py"]}}]}}
        with mock.patch.object(ponte, "rodar_comando", **mais) as comando:
            return ponte.atender(pacote, {"c": conexao}, {"acao": acao, "etapa": "bronze", "caminho": ""}), comando

    def test_so_roda_o_que_a_configuracao_deixa(self):
        pedido, comando = self.pedir("rodar", {"tipo": "systemd", "unidade": "carga", "rodar": True})
        self.assertEqual(pedido, {"pedido": True})
        comando.assert_called_once_with(["systemctl", "start", "--no-block", "carga.service"])
        for conexao in ({"tipo": "systemd", "unidade": "carga"}, {"tipo": "systemd", "unidade": "--now", "rodar": True}, {"tipo": "arquivos", "unidade": "carga", "rodar": True}):
            pedido, comando = self.pedir("rodar", conexao)
            self.assertEqual(pedido, {"erro": "arquivo_falhou"})
            comando.assert_not_called()

    def test_codigo_so_dos_arquivos_declarados(self):
        saida = io.BytesIO()
        with tarfile.open(fileobj=saida, mode="w") as pacote:
            for nome in ("./a/a.py", "b.py", "segredo.py", "../b.py"):
                item = tarfile.TarInfo(nome)
                item.size = len(nome)
                pacote.addfile(item, io.BytesIO(nome.encode()))
            atalho = tarfile.TarInfo("link.py")
            atalho.type, atalho.linkname = tarfile.SYMTYPE, "segredo.py"
            pacote.addfile(atalho)
        pedido, _ = self.pedir("codigo", {"tipo": "codigo", "comando": ["tar"]}, return_value=saida.getvalue())
        self.assertEqual(pedido, {"arquivos": [{"nome": "b.py", "texto": "b.py"}, {"nome": "a/a.py", "texto": "./a/a.py"}]})
        pedido, _ = self.pedir("codigo", {"tipo": "codigo", "comando": ["tar"]}, return_value=b"nada")
        self.assertEqual(pedido, {"erro": "arquivo_falhou"})

    def test_o_servico_nao_fica_sabendo_onde_as_coisas_estao(self):
        descrita = ponte.descrever_pipeline(
            {"nome": "Cargas", "execucoes": {"conexao": "s", "avisos": {"4": "x"}, "novidades": "SELECT 1"},
             "etapas": [{"id": "a", "conexao": "f", "pasta": "x"}, {"id": "b", "codigo": {"conexao": "c", "arquivos": ["b.py"]}}]},
            {"s": {"tipo": "systemd", "unidade": "carga"}})
        self.assertEqual(descrita, {"nome": "Cargas", "execucoes": {"novidades": "SELECT 1", "pode_rodar": False},
                                    "etapas": [{"id": "a", "tem_arquivos": True, "codigo": []}, {"id": "b", "tem_arquivos": False, "codigo": ["b.py"]}]})


if __name__ == "__main__":
    unittest.main()
