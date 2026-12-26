# 04 — Historial y decisiones del proyecto

## Octubre de 2026 — Origen de Clima

- Se planteó una aplicación meteorológica gratuita e instalable en Android, que tome GPS y presente condiciones actuales, humedad, sensación térmica, lluvia, próximas horas y siete días.
- Se eligió comparar SMN/WRF Argentina, ECMWF, GFS e ICON, enfatizando consenso y diferencias entre modelos.
- Se desplegó como PWA en GitHub Pages.
- Se revisó la instalación: primero no aparecía la opción; después se confirmó que el botón de instalar funcionaba.
- Se personalizó el icono/logo y se discutió un defecto de interpretación en el “consenso dividido 2/2” cuando cada modelo podía tener un valor distinto.
- Se pidió mostrar coordenadas reales, centro de grilla y distancia respecto de la ubicación consultada. La exposición completa de puntos de grilla por modelo quedó sin confirmación de implementación.

## Noviembre de 2026 — Avisos y próxima lluvia

- El 12/11 se comprobó una notificación Web Push Android con icono personalizado, informando temperaturas nocturnas para San Miguel.
- El usuario confirmó que la notificación llegó automáticamente, con la PWA sin abrir.
- Se pidió un aviso textual de próxima lluvia para la ubicación actual, en una ventana de 24 h, con mensaje claro si no se prevé lluvia y aviso aproximado si hay coincidencia de modelos. La lógica actual está en rainOutlookDetails.
- Se distinguió la intensidad en mm/h del riesgo de inundación: no existe umbral universal de mm que equivalga a alerta oficial.
- El 30/11 se implementaron dos mejoras en el repositorio: indicador de intensidad (nivel, mm/h y votos) y barras de precipitación proporcionales con escalas diferenciadas para horas y días.
- PR documentado: https://github.com/roxkleis/clima-app/pull/3, fusionado a main con commit a652dcc5e2d7dca128d1e8384e5d8224544496f5.
- Tras el merge, se corroboró que Pages entregaba el nuevo HTML usando una URL con parámetro de consulta (la URL simple inicialmente entregó versión anterior por caché).

## Diciembre de 2026 — Hora de ocurrencia

- El 01/12 se solicitó extender “Lluvia probable en aproximadamente 6 horas” con hora visible entre paréntesis, por ejemplo “(13:00 h)”.
- Se implementó cálculo a partir del punto medio del intervalo horario y formateo local de 24 h.
- Archivos actualizados: app.js, index.html y sw.js (versionado de recursos y caché). Último commit de aquella publicación: 5b273c10140f5ab809b9a75d2cb92fb6345b8817.
- Se realizó validación sintáctica de JavaScript y caso de formato “13:00” para Buenos Aires. No se registró una prueba visual posterior en el dispositivo para ese cambio.
- El 25/12 se elaboró este dossier para continuidad, contrastando los archivos presentes en main con el historial del proyecto.
- El 25/12, en una auditoría posterior, se corrigió la documentación del despliegue del Worker. El dossier decía que no había que asumir un despliegue automático, pero `.github/workflows/deploy-worker.yml` lo despliega en cada push a main que modifica `worker/**`; hay 33 ejecuciones registradas, la última correcta el 25/11 (e5c66f9). Se documentaron también los cron del Worker y el workflow `smn-wrf.yml` que carga el WRF a R2. Archivos: docs/02, 03, 04 y 05. Pruebas: lectura de los workflows y de wrangler.toml, consulta de ejecuciones por la API pública de GitHub. Solo documentación: sin cambios de código ni despliegue. Rama `docs/worker-despliegue-automatico`.
- El 25/12 se corrigió la precisión del consenso en app.js (v40, caché v35), en la rama `fix/precision-consenso`:
  - la lluvia horaria y la actual pasaron a la mediana de todos los modelos, ya que antes un modelo con lluvia podía quedar afuera por pronosticar otra temperatura;
  - el ícono diario dejó de ser el del segundo modelo de la lista (en la práctica GFS), y el horario el del modelo de temperatura intermedia: ahora es la mediana por severidad (representativeWeatherCode);
  - el desempate de la condición actual ya no favorece a “despejado”;
  - los datos ausentes ya no se muestran como 0 mm ni como despejado;
  - la observación SMN como tiempo actual se limita a 90 minutos (antes 180).

  Archivos: app.js, index.html, sw.js, tests/app-logic.test.mjs y docs 01, 02, 03, 04, 05 y 06. Pruebas: 13 casos con node:test, de los cuales 10 fallaban con el código anterior; node --check; render completo con datos reales de los cuatro modelos para Buenos Aires, comparado con la versión anterior. Ejemplo real: para el 25/12 la versión anterior mostraba “Tormenta” solo porque GFS la pronosticaba; ECMWF e ICON daban chaparrones, que es lo que muestra la versión nueva. Pendiente: prueba visual en Android tras la publicación. Publicado el 25/12 por avance directo de main a e73837c (sin PR, a pedido del usuario); Pages verificado con app.js?v=40 y caché v35; no corrió el despliegue del Worker.
- El 25/12 se aceleró la carga del frontend (app.js v41, caché v36), en la rama `perf/carga-rapida`:
  - al abrir, se muestra enseguida el último pronóstico guardado, rotulado “Guardado el …”, mientras se obtienen la ubicación y los modelos;
  - la carga es escalonada: se muestra el pronóstico cuando responde Open-Meteo y vence una espera de gracia de 2,5 s desde el inicio de las consultas, y se completa al llegar SMN WRF, la observación y el nombre de la ubicación. El estado “ready”, que dispara el parte de Gemini, se publica una sola vez, con todas las fuentes;
  - el GPS acepta una posición de hasta 10 minutos en el primer intento;
  - el Service Worker sirve desde la caché los activos versionados, y la página principal pide primero a la red pero recurre a la copia si la red tarda más de 3 s.

  Archivos: app.js, sw.js, index.html, tests/app-logic.test.mjs y docs 01, 02, 03, 04, 05 y 06. Pruebas: 17/17 con node:test; los cuatro casos nuevos de carga fallan con la v40 en tres casos, y el de fuentes rápidas se comporta igual en ambas. Medición con red real para Buenos Aires, sin pronóstico guardado: v40 mostraba el pronóstico a los 2,8–3,7 s; v41 lo muestra a los 2,4–2,6 s y lo completa a los ~3,4 s. Con SMN lento (7 s medidos), v41 sigue mostrando a los 2,5 s. No se midieron desde Node la vista inmediata del guardado ni el ahorro del GPS: requieren Android. Publicado el 25/12 por avance directo de main a fc5765e; Pages verificado con v41 y caché v36.
- El 25/12 se agregó caché al Worker, en la rama `perf/worker-cache`:
  - `/forecast` cachea los datos por corrida, etag de forecast.bin, punto de grilla y horas, con 1 h de vigencia y dos niveles: memoria del isolate y Cache API (worker/src/edge-cache.js). Los metadatos y el etag se memorizan 60 s;
  - cada lectura de punto usa `onlyIf: { etagMatches }`. Si se publica una corrida nueva a mitad de la consulta, se reintenta una vez con metadatos frescos;
  - mientras forecast.bin es más nuevo que metadata.json (subida en curso), no se cachea;
  - `/observation` cachea por celda de ~5 km: 10 min con dato y 5 min sin dato. Sin observación reciente responde 200 con `observation: null` y `reason`, en vez de error 500;
  - la cabecera `X-Clima-Cache` (MISS / HIT-memory / HIT-edge / BYPASS) permite verificar el comportamiento en producción.

  Archivos: worker/src/index.js, worker/src/edge-cache.js (nuevo), tests/worker-cache.test.mjs (nuevo) y docs 02, 03, 04, 05 y 06. Pruebas: 6 casos nuevos con R2 y red simulados, y el cuerpo de /forecast es idéntico byte a byte al de la versión anterior con el mismo R2 simulado. Publicado el 25/12 por avance directo de main a b749ca6 (Deploy SMN Worker: success). En producción, `/forecast` con caché responde en 0,1–0,8 s, contra 2,3–5,4 s sin caché, y `/observation` ya no da 500.
- El 25/12 se agregó un binario SMN WRF ordenado por punto, en la rama `perf/forecast-por-punto`:
  - scripts/smn_layout.py (nuevo) transpone forecast.bin por bloques con np.memmap;
  - el preprocesador sube `smn/runs/{runId}/forecast-point.bin` antes que metadata.json (campo `pointBinary`) y conserva solo las dos corridas más recientes;
  - el Worker lee la serie de un punto con una sola petición a R2 en lugar de una por lead (67–73);
  - forecast.bin se sigue publicando y el Worker lo usa si metadata no trae `pointBinary`, así que el orden de despliegue no importa.

  Archivos: scripts/preprocess_smn_wrf.py, scripts/smn_layout.py, worker/src/index.js, tests/worker-point-layout.test.mjs y tests/test_smn_layout.py (nuevos), docs 02, 03, 04, 05 y 06. Pruebas:
  - Node 27/27 y Python 6/6;
  - cruce real Python → Worker con cuerpo idéntico y 67 → 1 lecturas;
  - cuerpo idéntico al del Worker publicado sobre forecast.bin.

  Al fusionar se despliega el Worker; el preprocesador cambia desde la siguiente corrida del SMN.

  Publicado el 25/12 por avance directo de main a 220d03b (Deploy SMN Worker: success). La corrida vigente, 2026122518, se procesó con el script anterior, así que el Worker sigue leyendo forecast.bin: primera consulta 2,5–3,2 s, con caché 0,2–0,4 s, HTTP 200. Queda pendiente verificar la primera corrida procesada con el script nuevo (00 UTC del 26/12).
- **Incidente del 26/12: corrida SMN publicada a medio subir.** El workflow corrió a las 02:23 UTC, mientras el SMN todavía subía la corrida 00 UTC (último archivo a las 02:37 UTC), y publicó 2026122600 con 7 horas (leads 0–6). El log muestra que solo había 2 archivos, los leads 0 y 6. A las 10:14 UTC vio ese runId ya publicado y no hizo nada. Se recuperó a las 16:29 UTC, cuando la ejecución programada publicó la corrida 2026122612 completa (73 leads) con el script nuevo. Con el binario por punto, la primera consulta de un punto bajó a 0,57–1,4 s (antes 2,5–5,4 s). Desde entonces `/forecast` devolvió una sola hora (lead 6, ya pasada) y el consenso funcionó sin el SMN WRF.
  - La causa existía antes de la rama por punto: `choose_run` publicaba la corrida más nueva sin mirar si estaba completa y no la completaba después.
  - El arreglo está en la rama `fix/smn-corrida-incompleta`. scripts/smn_runs.py (nuevo, `select_run`) saltea la corrida más nueva mientras tenga menos de 73 horas y no hayan pasado 6 h desde su inicio, y usa la anterior completa. Si una corrida publicada ahora tiene más horas, la vuelve a procesar.
  - Archivos: scripts/smn_runs.py, scripts/preprocess_smn_wrf.py, tests/test_smn_runs.py (nuevo) y tests/worker-point-layout.test.mjs (la prueba dependía del minuto en que corría).
  - Publicado el 26/12 por avance directo de main a 18c3ad1, sin despliegue del Worker. La ejecución manual 51982183357 con ese commit terminó con éxito: “2026122612: 73/73”, “2026122600: 73/73” y “Published run 2026122612 (73 leads) is up to date. Nothing to do.”
  - Pruebas: Python 14/14, con los dos momentos reales del incidente, y Node 27/27.

## Decisiones relevantes

1. La UI debe priorizar lectura rápida, pero permitir comparar modelos.
2. La observación SMN real se prefiere para condición actual si es reciente; el pronóstico continúa basado en modelos.
3. “Mayoría” debe explicarse según votos disponibles y faltantes, evitando certeza ficticia.
4. Intensidad prevista y alerta oficial son conceptos separados.
5. Los mm por hora y mm por día se muestran con escalas distintas.
6. La hora prevista de lluvia es aproximada, no compromiso de minuto exacto.
7. PWA offline y notificaciones forman parte del producto, por lo que cambios de cache y Service Worker se tratan como parte de cada entrega.

## Qué no afirmar

- No indicar que GPS→centro de grilla y distancia por cada modelo está terminado sin revisar interfaz y fuentes.
- No asegurar funcionamiento Push con navegador totalmente detenido o tras reinicio sin una prueba.
- No asumir que un merge a main que toca `worker/**` queda solo en GitHub: el workflow “Deploy SMN Worker” lo despliega automáticamente a producción. Tampoco asumir que ese despliegue funcionó sin revisar Actions, ni que aplicó migraciones D1 o secretos: no lo hace.
- No asumir alertas de inundación oficiales a partir de una intensidad visual.
