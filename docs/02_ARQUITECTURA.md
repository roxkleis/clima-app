# 02 — Arquitectura y fuentes de datos

## Mapa de componentes

Frontend estático en GitHub Pages (index.html, app.js, CSS, iconos, manifest.json, sw.js)
→ GPS o ciudad manual
→ API Open-Meteo por modelo: ECMWF / GFS / ICON
→ Cloudflare Worker propio: WRF del SMN, observaciones SMN, alertas SMN, Web Push y Gemini
→ Cloudflare R2 para datos del pronóstico SMN; Cloudflare D1 para suscripciones/avisos/índice CAP.

Rutas base confirmadas:

- GitHub: https://github.com/roxkleis/clima-app
- Pages: https://roxkleis.github.io/clima-app/
- Worker: https://clima-consenso-smn.roxkleis.workers.dev

## Archivos clave

| Archivo o área | Función |
| --- | --- |
| index.html | Estructura de tarjetas, avisos, detalle por modelos, notificaciones y chat. |
| app.js | GPS, peticiones, consenso, próxima lluvia, barras, renderizado, caché local y Push del cliente. |
| styles.css / atmosphere.css | Diseño, barras y animaciones visuales. |
| observation-ui.js / observation-ui.css | Interfaz de observaciones y métricas. |
| gemini-ui.js / gemini-ui.css | Integración visual de Gemini y consultas. |
| manifest.json | Identidad e instalabilidad de la PWA. |
| sw.js | Caché offline, recepción de push y click en notificaciones. |
| worker/src/index.js | API HTTP y cron, lectura del modelo SMN, observaciones y coordinación. |
| worker/src/alerts.js | Motor de avisos meteorológicos y programación. |
| worker/src/push.js | Entrega de notificaciones Push. |
| worker/src/gemini-http.js | Rutas de Gemini. |
| worker/src/smn-alerts.js | Consulta de alertas SMN para coordenadas. |
| worker/wrangler.toml | Bindings y disparadores de Cloudflare Worker. |

Revisar el árbol completo antes de asegurar que este listado cubre todos los archivos.

## Datos meteorológicos

- ECMWF: endpoint https://api.open-meteo.com/v1/ecmwf
- GFS: endpoint https://api.open-meteo.com/v1/gfs
- ICON: endpoint https://api.open-meteo.com/v1/dwd-icon
- SMN WRF: endpoint del Worker en /forecast, consultado con lat, lon y hours=72.
- Observación SMN: /observation del mismo Worker. Si hay observación reciente, puede aportar temperatura, humedad y viento. Se cachea por celda de ~5 km durante 10 min (5 min si no hay dato); sin observación reciente responde 200 con `observation: null` y `reason`.
- Alertas oficiales: /alerts/smn?lat=...&lon=... del Worker, basadas en el índice de avisos CAP.

El frontend solicita datos horarios de temperatura, humedad, temperatura aparente, precipitación, código de tiempo y viento; GFS/ICON incluyen probabilidad horaria. También solicita datos diarios de extremos y acumulación de lluvia.

El Worker WRF usa metadatos de grilla y proyección Lambert cónica conforme para localizar el punto de grilla. Lee desde R2 el objeto smn/forecast.bin y metadatos smn/metadata.json, con variables temperatura, humedad, precipitación y viento. Los resultados WRF contienen índices x/y del punto cercano, pero la interfaz aún debería revisar si expone la latitud/longitud reales de cada centro de grilla.

forecast.bin está ordenado por lead (cada lead contiene toda la grilla), así que la serie de un punto requiere una lectura por lead: unas 68–73 lecturas a R2, limitadas por las conexiones simultáneas del Worker.

Desde la rama perf/forecast-por-punto, el preprocesador también publica una copia **ordenada por punto**, generada con scripts/smn_layout.py:

- **Archivo y orden:** `smn/runs/{runId}/forecast-point.bin`, con orden [punto][lead][variable].
- **Referencia:** metadata.json la indica en `pointBinary.key`.
- **Lectura:** el Worker lee la serie completa del punto con **una sola petición**: offset `(punto × leads + primer lead) × 10`.
- **Consistencia:** la clave es única por corrida y se sube antes que metadata.json, así que los metadatos nunca apuntan a un binario a medio publicar y no hace falta el control de etag. Si la corrida referenciada ya no existe, el Worker relee los metadatos una vez.
- **Limpieza:** se conservan la corrida vigente y la anterior.
- **Compatibilidad:** forecast.bin se sigue publicando. Si metadata.json no trae `pointBinary`, el Worker usa el camino anterior, descripto abajo.

Además, `/forecast` usa una caché (worker/src/edge-cache.js):

- **Niveles:** memoria del isolate y, además, Cache API si está disponible en workers.dev.
- **Clave:** corrida + versión del binario (clave de forecast-point.bin o etag de forecast.bin) + punto de grilla + primer lead y cantidad; vigencia de 1 h.
- **Metadatos:** metadata.json y el etag de forecast.bin se memorizan 60 s.
- **Consistencia (camino anterior, solo forecast.bin):** cada lectura exige `onlyIf: { etagMatches }`; si el binario cambió, se reintenta una vez. No se cachea mientras forecast.bin es más nuevo que metadata.json.
- **Cabecera `X-Clima-Cache`:** MISS, HIT-memory, HIT-edge o BYPASS.

El cron de tormentas consulta `/forecast` para cada suscriptor, lo que mantiene la caché caliente en esos puntos.

## Algoritmos relevantes en app.js

- currentSnapshot + consensusFor: agrupa temperaturas de modelos con tolerancia de 1 °C; la observación SMN puede prevalecer para el valor actual. Desde app.js?v=40 la precipitación del consenso es la mediana de **todos** los modelos que la informan (no solo del grupo térmico) y queda null si nadie la informa.
- representativeWeatherCode (v40): código de tiempo representativo entre modelos para la condición actual, cada hora y cada día. Toma la mediana por severidad (el código WMO crece con la severidad); con cantidad par, el menor de los dos centrales, de modo que lluvia o tormenta solo se muestran si las pronostica una mayoría. Sin códigos devuelve null (“Condición no disponible”).
- rainVote + rainSeries: interpreta precipitación y códigos de tiempo, tratando datos ausentes como indeterminados.
- rainOutlookDetails: recorre ventanas horarias de 24 horas. Declara lluvia probable cuando hay al menos dos votos positivos y más positivos que negativos entre modelos con voto. Conviene revisar este umbral si la exigencia de producto es mayoría estricta de los cuatro.
- El instante mostrado se calcula usando el punto medio del intervalo horario y se formatea en hora civil del navegador, en formato de 24 h.
- rainIntensityLevel: categorías visuales de mm/h (2, 5, 10, 20 y 40).
- rainChartScale: escala lineal de barras, mínimo 40 para horas y 50 para días, redondeando hacia arriba en decenas.
- hourlyForecast/renderHourly y dailyForecast/renderDaily: resumen y visualización de horas y días. La lluvia de cada hora es la mediana de todos los modelos de esa hora; la de cada día, la mediana de los acumulados diarios (null si falta, mostrado “—mm”).
- fetchNearestSMNObservation: acepta la observación solo si tiene hasta 90 minutos (OBSERVATION_MAX_AGE_MINUTES, mismo umbral que el contexto de Gemini) y la estación está a 50 km o menos. El Worker sigue aceptando hasta 180 minutos; el filtro se aplica en el cliente.
- loadWeather (v41), en este orden:
  1. muestra el pronóstico guardado como vista previa (showSavedWeather con preview, sin publicar estado);
  2. obtiene la posición (getBestPosition acepta posiciones de hasta 10 minutos: POSITION_MAX_AGE);
  3. lanza en paralelo Open-Meteo ×3, SMN WRF, la observación y la geocodificación;
  4. con Open-Meteo resuelto, espera a las fuentes lentas hasta SLOW_SOURCE_GRACE_MS (2,5 s desde el inicio de las consultas) y muestra lo disponible;
  5. al completarse las fuentes lentas, vuelve a renderizar.

  “ready” se publica una sola vez, al final, porque gemini-ui.js genera un parte por cada “ready”. Sin Open-Meteo, espera a SMN.
- sw.js (caché v36): los activos precacheados se sirven desde la caché, porque son inmutables dentro de cada versión CACHE. La navegación a la app pide primero a la red y, si tarda más de NAVIGATION_TIMEOUT_MS (3 s), responde con la copia, mientras la red sigue actualizando la caché.

## Infraestructura Cloudflare

Configuración declarada en worker/wrangler.toml:

- Worker: clima-consenso-smn, archivo de entrada src/index.js.
- R2 binding: SMN_DATA, bucket clima-consenso-smn.
- D1 binding: DB, base clima-consenso-notifications.
- Cron (UTC, definidos en wrangler.toml y despachados en worker/src/alerts.js):
  - `*/5 * * * *`: alertas oficiales SMN (índice CAP).
  - `0,5,10 8,23 * * *`: resúmenes de las 05:00 y 20:00 de Argentina (UTC−3).
  - `1,16,31,46 * * * *`: tormentas importantes por consenso multimodelo.
- Secretos: GEMINI_API_KEY y claves privadas VAPID deben estar protegidos en Cloudflare. El valor público VAPID se publica deliberadamente; no copiar claves privadas a documentación.
- Despliegue: automático mediante GitHub Actions (`.github/workflows/deploy-worker.yml`) cuando un push a main modifica `worker/**`. No aplica migraciones D1 ni secretos. Ver 03_OPERACION_Y_DESPLIEGUE.md.
- Carga del WRF a R2: GitHub Actions (`.github/workflows/smn-wrf.yml`) con `scripts/preprocess_smn_wrf.py`, programado cada hora.

## Integraciones de IA

La app hace POST a /gemini/overview o /gemini/chat. El README describe cuotas compartidas, migración D1 0003 y un índice CAP con migración 0004. Estas dependencias requieren verificación de estado en el entorno real antes de cualquier despliegue del backend.
