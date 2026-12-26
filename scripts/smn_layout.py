"""
Reordenamiento del binario SMN WRF a orden por punto de grilla.

forecast.bin (orden por lead):  [lead][punto][variable]
forecast-point.bin (por punto): [punto][lead][variable]

Con el orden por punto, la serie completa de un punto es un único rango
contiguo, así que el Worker la lee con una sola petición a R2.

Solo depende de numpy para poder probarlo sin las dependencias de NetCDF.
"""

from __future__ import annotations

from pathlib import Path

import numpy as np

DTYPE = "<i2"
BYTES_PER_VALUE = 2
# 65536 puntos x 73 leads x 5 variables x 2 bytes ~ 48 MB por bloque en memoria.
DEFAULT_CHUNK_POINTS = 65536


def write_point_major(
    src_path: Path,
    dst_path: Path,
    lead_count: int,
    grid_size: int,
    variable_count: int,
    chunk_points: int = DEFAULT_CHUNK_POINTS,
) -> int:
    """
    Transpone src_path (orden por lead) a dst_path (orden por punto) por
    bloques de puntos, sin cargar el archivo completo en memoria.

    Devuelve el tamaño en bytes del archivo generado.
    """

    expected = lead_count * grid_size * variable_count * BYTES_PER_VALUE
    actual = Path(src_path).stat().st_size
    if actual != expected:
        raise RuntimeError(
            f"forecast.bin mide {actual} bytes; se esperaban {expected} "
            f"({lead_count} leads x {grid_size} puntos x {variable_count} variables)"
        )

    src = np.memmap(
        src_path,
        dtype=DTYPE,
        mode="r",
        shape=(lead_count, grid_size, variable_count),
    )
    dst = np.memmap(
        dst_path,
        dtype=DTYPE,
        mode="w+",
        shape=(grid_size, lead_count, variable_count),
    )

    for start in range(0, grid_size, chunk_points):
        stop = min(start + chunk_points, grid_size)
        dst[start:stop] = np.swapaxes(src[:, start:stop, :], 0, 1)

    dst.flush()
    del dst
    del src

    return Path(dst_path).stat().st_size


def point_binary_key(prefix: str, run_id: str) -> str:
    """Clave inmutable por corrida: metadata.json la referencia recién al final."""
    return f"{prefix}/runs/{run_id}/forecast-point.bin"


def run_prefixes_to_delete(keys: list[str], prefix: str, keep: int = 2) -> list[str]:
    """
    Dadas las claves bajo {prefix}/runs/, devuelve las que pertenecen a
    corridas viejas, conservando las `keep` corridas más recientes (la
    vigente y la anterior, que puede seguir en uso durante la transición).
    """

    base = f"{prefix}/runs/"
    runs = sorted(
        {key[len(base):].split("/", 1)[0] for key in keys if key.startswith(base) and "/" in key[len(base):]},
        reverse=True,
    )
    stale = set(runs[keep:])
    return [key for key in keys if key.startswith(base) and key[len(base):].split("/", 1)[0] in stale]
