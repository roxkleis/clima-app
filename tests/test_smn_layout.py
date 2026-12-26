"""
Pruebas del reordenamiento por punto (scripts/smn_layout.py).
Solo requieren numpy. Ejecutar desde la raíz del repositorio:

    python -m unittest discover -s tests -p "test_*.py"
"""

import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))

from smn_layout import point_binary_key, run_prefixes_to_delete, write_point_major  # noqa: E402


class WritePointMajorTest(unittest.TestCase):
    def _roundtrip(self, leads, grid, variables, chunk):
        rng = np.random.default_rng(42)
        src = rng.integers(-32768, 32767, size=(leads, grid, variables), dtype=np.int16)
        with tempfile.TemporaryDirectory() as tmp:
            src_path = Path(tmp) / "forecast.bin"
            dst_path = Path(tmp) / "forecast-point.bin"
            src.astype("<i2").tofile(src_path)
            size = write_point_major(src_path, dst_path, leads, grid, variables, chunk_points=chunk)
            dst = np.fromfile(dst_path, dtype="<i2").reshape(grid, leads, variables)
        self.assertEqual(size, src.nbytes)
        # dst[punto, lead, variable] == src[lead, punto, variable]
        np.testing.assert_array_equal(dst, np.swapaxes(src, 0, 1))
        # Byte a byte: el registro (punto g, lead l) empieza en (g * leads + l) * variables * 2.
        g, l = grid - 1, leads - 1
        flat = dst.reshape(-1)
        start = (g * leads + l) * variables
        np.testing.assert_array_equal(flat[start:start + variables], src[l, g])

    def test_bloques_que_no_dividen_la_grilla(self):
        self._roundtrip(leads=73, grid=1001, variables=5, chunk=64)

    def test_un_solo_bloque(self):
        self._roundtrip(leads=3, grid=10, variables=5, chunk=65536)

    def test_tamano_inconsistente_falla(self):
        with tempfile.TemporaryDirectory() as tmp:
            src_path = Path(tmp) / "forecast.bin"
            np.zeros(10, dtype="<i2").tofile(src_path)
            with self.assertRaises(RuntimeError):
                write_point_major(src_path, Path(tmp) / "out.bin", 2, 3, 5)


class RunsCleanupTest(unittest.TestCase):
    def test_clave_por_corrida(self):
        self.assertEqual(point_binary_key("smn", "2026122512"), "smn/runs/2026122512/forecast-point.bin")

    def test_conserva_las_dos_corridas_mas_recientes(self):
        keys = [
            "smn/runs/2026122500/forecast-point.bin",
            "smn/runs/2026122506/forecast-point.bin",
            "smn/runs/2026122512/forecast-point.bin",
            "smn/runs/2026122418/forecast-point.bin",
            "smn/forecast.bin",
        ]
        self.assertEqual(
            sorted(run_prefixes_to_delete(keys, "smn")),
            ["smn/runs/2026122418/forecast-point.bin", "smn/runs/2026122500/forecast-point.bin"],
        )

    def test_con_dos_corridas_no_borra_nada(self):
        keys = ["smn/runs/2026122506/forecast-point.bin", "smn/runs/2026122512/forecast-point.bin"]
        self.assertEqual(run_prefixes_to_delete(keys, "smn"), [])


if __name__ == "__main__":
    unittest.main()
