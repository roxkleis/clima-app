"""
Elección de la corrida SMN WRF a publicar (sin dependencias, para poder probarla).

El SMN sube los 73 archivos horarios de cada corrida a lo largo de unos
40 minutos. Si el workflow corre en medio de esa subida, ve solo las
primeras horas. Antes se publicaba esa corrida parcial y, como su runId
ya figuraba publicado, nunca se completaba (26/12/2026: la corrida 00 UTC
quedó con 7 horas todo el día).
"""

from __future__ import annotations

import datetime as dt

# Leads 0..72 de las corridas deterministas horarias.
EXPECTED_LEADS = 73

# Si una corrida sigue incompleta pasado este tiempo desde su inicio, se
# publica igual: es mejor que quedarse con una corrida vieja indefinidamente.
PARTIAL_RUN_GRACE = dt.timedelta(hours=6)


def select_run(runs, current, now, expected=EXPECTED_LEADS, grace=PARTIAL_RUN_GRACE):
    """
    runs: lista [(init_dt, {lead: key})] de la más nueva a la más vieja.
    current: latest.json publicado (o None).

    Devuelve (init_dt, leads) a procesar, o None si no hay nada que hacer.

    - Se salta la corrida más nueva mientras esté incompleta y dentro del
      margen (el SMN la está subiendo) y se considera la anterior.
    - Una corrida ya publicada se vuelve a procesar si ahora tiene más leads.
    """

    for init_dt, leads in runs:

        if len(leads) < expected and now - init_dt < grace:
            continue

        run_id = init_dt.strftime("%Y%m%d%H")

        if (
            current
            and current.get("runId") == run_id
            and int(current.get("leadCount") or 0) >= len(leads)
        ):
            return None

        return init_dt, leads

    return None
