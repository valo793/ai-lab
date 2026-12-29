import re


def compactar(numeros):
    grupos = []
    for n in sorted(set(numeros)):
        if grupos and grupos[-1][1] == n - 1:
            grupos[-1][1] = n
        else:
            grupos.append([n, n])
    return ",".join(str(a) if a == b else f"{a}-{b}" for a, b in grupos)


def expandir(texto):
    saida = set()
    for parte in texto.split(",") if texto.strip() else []:
        achado = re.fullmatch(r"(-?\d+)(?:-(-?\d+))?", parte.strip())
        if not achado:
            raise ValueError(parte)
        a = int(achado[1])
        b = int(achado[2]) if achado[2] else a
        if b < a:
            raise ValueError(parte)
        saida.update(range(a, b + 1))
    return sorted(saida)
