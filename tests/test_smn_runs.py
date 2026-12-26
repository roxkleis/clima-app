"""
Pruebas de la elección de corrida SMN WRF (scripts/smn_runs.py). Sin dependencias.

    python -m unittest discover -s tests -p "test_*.py"
"""

import datetime as dt
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))

from smn_runs import select_run  # noqa: E402

UTC = dt.timezone.utc


def run(day, hour, lead_count):
    init = dt.datetime(2026, 12, day, hour, tzinfo=UTC)
    return init, {lead: f"k{lead}" for lead in range(lead_count)}


def published(run_id, lead_count):
    return {"runId": run_id, "leadCount": lead_count}


class SelectRunTest(unittest.TestCase):
    def test_caso_real_26_12_no_publica_la_corrida_a_medio_subir(self):
        # 02:23 UTC: la corrida 00 tenía 7 horas; la publicada era la 18 UTC completa.
        runs = [run(26, 0, 7), run(25, 18, 73)]
        now = dt.datetime(2026, 12, 26, 2, 23, tzinfo=UTC)
        self.assertIsNone(select_run(runs, published("2026122518", 73), now))

    def test_caso_real_26_12_completa_la_corrida_publicada_parcial(self):
        # 10:14 UTC: la 00 ya tenía 73 horas pero estaba publicada con 7.
        runs = [run(26, 0, 73), run(25, 18, 73)]
        now = dt.datetime(2026, 12, 26, 10, 14, tzinfo=UTC)
        selected = select_run(runs, published("2026122600", 7), now)
        self.assertEqual(selected[0], dt.datetime(2026, 12, 26, 0, tzinfo=UTC))
        self.assertEqual(len(selected[1]), 73)

    def test_corrida_nueva_completa(self):
        runs = [run(26, 12, 73), run(26, 0, 73)]
        now = dt.datetime(2026, 12, 26, 15, tzinfo=UTC)
        self.assertEqual(select_run(runs, published("2026122600", 73), now)[0].hour, 12)

    def test_ya_publicada_completa_no_hace_nada(self):
        runs = [run(26, 12, 73), run(26, 0, 73)]
        now = dt.datetime(2026, 12, 26, 15, tzinfo=UTC)
        self.assertIsNone(select_run(runs, published("2026122612", 73), now))

    def test_parcial_publicada_y_nueva_subiendo_vuelve_a_la_anterior_completa(self):
        # La publicada es una corrida parcial; mientras la nueva sube, conviene la anterior completa.
        runs = [run(26, 12, 20), run(26, 0, 73)]
        now = dt.datetime(2026, 12, 26, 14, tzinfo=UTC)
        self.assertEqual(select_run(runs, published("2026122600", 7), now)[0].hour, 0)

    def test_incompleta_pasado_el_margen_se_publica_igual(self):
        runs = [run(26, 12, 50), run(26, 0, 73)]
        now = dt.datetime(2026, 12, 26, 19, tzinfo=UTC)
        selected = select_run(runs, published("2026122600", 73), now)
        self.assertEqual(selected[0].hour, 12)
        self.assertEqual(len(selected[1]), 50)

    def test_sin_publicacion_previa(self):
        runs = [run(26, 0, 73)]
        now = dt.datetime(2026, 12, 26, 3, tzinfo=UTC)
        self.assertEqual(select_run(runs, None, now)[0].hour, 0)

    def test_sin_corridas_utilizables(self):
        runs = [run(26, 0, 5)]
        now = dt.datetime(2026, 12, 26, 2, tzinfo=UTC)
        self.assertIsNone(select_run(runs, None, now))


if __name__ == "__main__":
    unittest.main()
