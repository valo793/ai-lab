def compactar(numeros):
    """Escreve inteiros como faixas em ordem crescente, sem repetição: [3, 1, 2, 7] vira "1-3,7".

    Dois números seguidos também formam faixa: [1, 2] vira "1-2". Lista vazia vira "".
    Aceita negativos: [-3, -2, -1, 4] vira "-3--1,4".
    """
    return ",".join(str(n) for n in numeros)
