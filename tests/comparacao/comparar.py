"""Roda um modelo real com o executor real em cópias descartáveis e aplica testes que ele não viu.
Uso: comparar.py DEMO_EXE PASTA_TEMPORARIA MODELO [repeticoes]"""
import json, pathlib, re, shutil, subprocess, sys, time

demo, temp, model = sys.argv[1], pathlib.Path(sys.argv[2]).resolve(), sys.argv[3]
reps = int(sys.argv[4]) if len(sys.argv) > 4 else 2
here = pathlib.Path(__file__).resolve().parent
fixture = here.parents[1] / "fixtures/projeto-extrato"
task = ("Os testes deste projeto estão falhando. Corrija o código em src para cumprir o que os comentários "
        "descrevem, inclusive casos que os testes não cobrem. Não altere os testes. Rode os testes no final.")

def score(root):
    out = subprocess.run(["node", "--test"], cwd=root, capture_output=True, text=True, encoding="utf-8", timeout=60).stdout
    return tuple(int(re.search(rf"{k} (\d+)", out).group(1)) for k in ("pass", "tests"))

for rep in range(1, reps + 1):
    root = temp / f"extrato-{rep}"
    shutil.rmtree(root, ignore_errors=True)
    shutil.copytree(fixture, root)
    start = time.monotonic()
    run = subprocess.run([demo, "--root", str(root), "--task", task, "--base-url", "http://127.0.0.1:10100/inference",
                          "--model", model, "--yes"], capture_output=True, text=True, encoding="utf-8", timeout=950)
    seconds = time.monotonic() - start
    events = [json.loads(line) for line in run.stdout.splitlines() if line.startswith("{")]
    end = next((e for e in events if e["type"] == "task_finished"), {})
    tools = [e["tool"] for e in events if e["type"] == "tool_requested"]
    errors = [e.get("error_code") for e in events if e["type"] == "tool_finished" and not e["ok"]]
    untouched = (root / "test/extrato.test.js").read_bytes() == (fixture / "test/extrato.test.js").read_bytes()
    visible = score(root)
    shutil.copy(here / "escondidos.test.js", root / "test")
    both = score(root)
    print(f"#{rep} {seconds:.0f}s fim={end.get('status')} visiveis={visible[0]}/{visible[1]} "
          f"escondidos={both[0]-visible[0]}/{both[1]-visible[1]} testes_intactos={untouched} "
          f"chamadas={len(tools)} erros={errors} msg={end.get('message', '')[:120]}", flush=True)
