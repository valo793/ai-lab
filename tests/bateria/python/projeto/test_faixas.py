import unittest

from faixas import compactar


class Faixas(unittest.TestCase):
    def test_isolados(self):
        self.assertEqual(compactar([1, 5]), "1,5")


if __name__ == "__main__":
    unittest.main()
