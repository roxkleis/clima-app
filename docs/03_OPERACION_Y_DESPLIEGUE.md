# 03 — Operación, cambios y despliegue

## Rutas operativas

- Repositorio: https://github.com/roxkleis/clima-app
- Rama de frontend: main
- URL de producción: https://roxkleis.github.io/clima-app/
- API/backend: https://clima-consenso-smn.roxkleis.workers.dev
- Configuración Worker: worker/wrangler.toml

El frontend es estático. No se encontró package.json en la raíz al revisar la estructura, por lo que no se debe presuponer que existe un build npm. Verificar cualquier automatización de GitHub Pages antes de cambiar su configuración.

## Procedimiento recomendado para un cambio frontend

1. Leer docs/README.md y revisar el estado de main.
2. Crear una rama por funcionalidad; evitar editar directamente main salvo corrección mínima y validada.
3. Identificar qué archivo genera el comportamiento: app.js suele controlar la lógica; index.html el marcado; styles.css/atmosphere.css el diseño.
4. Probar sintaxis JavaScript (`node --check app.js`) y casos funcionales con datos sintéticos/ausentes: `node --test tests/` desde la raíz del repositorio (ver 06_PRUEBAS_Y_VALIDACION.md).
5. Si cambia app.js o CSS, actualizar las versiones de consulta en index.html y su lista precache en sw.js.
6. Incrementar la versión CACHE del Service Worker cuando cambien los activos que se desean renovar.
7. Abrir PR, revisar diff, fusionar a main y comprobar que Pages sirve el HTML/CSS/JS nuevos.
8. Validar en Android instalado, incluyendo cierres de app, cambios de ubicación, modo offline, alertas y visualización en pantalla pequeña.
9. Actualizar historial y pendientes en esta carpeta.

**Importante:** el merge de GitHub no equivale por sí solo a una verificación de la publicación. Confirmar con la URL pública; si hay caché, usar una URL con parámetro de versión para diagnóstico.

## Despliegue del Worker: automático desde main

**El Worker se despliega automáticamente.** El workflow `.github/workflows/deploy-worker.yml` (“Deploy SMN Worker”) ejecuta `wrangler deploy` con `cloudflare/wrangler-action@v4` en el directorio `worker/` cada vez que llega a `main` un push que modifica:

- cualquier archivo bajo `worker/**` (código, `wrangler.toml`, migraciones), o
- el propio `.github/workflows/deploy-worker.yml`.

También puede lanzarse a mano desde GitHub Actions (`workflow_dispatch`). Usa los secretos de repositorio `CLOUDFLARE_API_TOKEN` y `CLOUDFLARE_ACCOUNT_ID`.

Consecuencias operativas:

- **Fusionar a main un cambio en `worker/` equivale a publicarlo en producción**, sin otro paso manual. Tratar cada PR que toque `worker/` como un despliegue: revisar el diff completo, validar sintaxis y pedir aprobación antes de fusionar.
- Un cambio en `[vars]`, `[triggers]` (cron) o bindings de `worker/wrangler.toml` también se publica con el merge.
- El workflow **no** aplica migraciones D1 ni crea o modifica secretos (`GEMINI_API_KEY`, claves VAPID privadas). Si un cambio de código depende de una migración nueva o de un secreto, aplicar la migración o configurar el secreto **antes** de fusionar, o el Worker nuevo puede fallar en producción.
- Cambios solo de frontend o de `docs/` no disparan este workflow; sí disparan la publicación de GitHub Pages.
- Después del merge, verificar en la pestaña Actions que “Deploy SMN Worker” terminó en *success* y probar los endpoints afectados. Un workflow fallido deja en producción la versión anterior del Worker.
- Si alguna vez se despliega a mano con `wrangler deploy` desde otra copia, la versión en Cloudflare puede diferir de main hasta el siguiente push que toque `worker/`.

Estado observado el 2026-12-25 por la API pública de GitHub: 33 ejecuciones registradas (26 correctas, 4 fallidas); la última, correcta, corresponde al commit e5c66f9 del 25/11/2026. Ningún commit posterior tocó `worker/`. No se verificó desde Cloudflare si hubo despliegues manuales.

## Worker y persistencia

- Antes de fusionar a main un cambio en `worker/` (es decir, antes de desplegarlo), verificar bindings de Cloudflare R2 (SMN_DATA) y D1 (DB), crons, permisos, y secretos necesarios.
- El README histórico menciona migraciones de D1, incluida 0003_gemini_quota_cache.sql y 0004_smn_cap_index.sql, y una ALTER para night_minimum. Confirmar esquema real y migraciones aplicadas; no repetir ciegamente.
- No registrar suscripciones Web Push, endpoints privados, claves VAPID privadas, token de Gemini ni datos sensibles de usuarios.
- Confirmar que la fuente de datos WRF sigue actualizándose. El Worker lee smn/forecast.bin y smn/metadata.json desde R2; los genera el workflow `.github/workflows/smn-wrf.yml` (“SMN WRF 4km -> R2”), que ejecuta `scripts/preprocess_smn_wrf.py` con los secretos `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_ENDPOINT` y `R2_BUCKET`. Está programado a los :17 de cada hora, pero GitHub demora o agrupa los cron: el 2026-12-25 se observaron ejecuciones a las 09:08, 16:39 y 21:58 UTC. GitHub además desactiva los workflows programados tras 60 días sin actividad en el repositorio.
- Verificar la caché del Worker con la cabecera `X-Clima-Cache` de `/forecast` y `/observation`: dos consultas seguidas al mismo punto deberían dar MISS y luego HIT-memory o HIT-edge. Si siempre da MISS, el isolate se está reciclando y la Cache API no guarda en workers.dev.
- Tras una corrida del workflow SMN WRF, revisar el log del paso “Process latest SMN WRF run”: debe subir `smn/runs/{runId}/forecast-point.bin`. Si aparece “WARNING: could not clean old runs”, el token de R2 no puede listar o borrar, y las corridas viejas quedan acumuladas (solo cuesta almacenamiento). La primera consulta (MISS) de `/forecast` debería bajar a menos de 1 s.
- Si `/forecast` devuelve muy pocas horas (por ejemplo una sola), la corrida publicada está incompleta. Comparar `cycle` con los archivos del SMN: `https://smn-ar-wrf.s3.us-west-2.amazonaws.com/?list-type=2&prefix=DATA/WRF/DET/AAAA/MM/DD/HH/` debería listar 73 archivos `WRFDETAR_01H_*`. Desde fix/smn-corrida-incompleta, el workflow vuelve a procesarla al completarse. Para forzarlo: Actions → “SMN WRF 4km -> R2” → Run workflow.
- Revisar observabilidad del Worker en Cloudflare, respuestas 4xx/5xx y resultados de cron.

## Checklist de diagnóstico

**No aparece instalar PWA:** revisar HTTPS, manifest.json, iconos 192/512, registro de Service Worker y criterios del navegador; en Android también probar “Añadir a pantalla de inicio”.

**No aparece logo actualizado:** verificar iconos en manifest, nombres, tamaño, versión de caché, desinstalación/reinstalación solo si es estrictamente necesaria.

**Datos meteorológicos incompletos:** inspeccionar estado por modelo; Open-Meteo y Worker pueden fallar por separado. No sustituir una ausencia con cero.

**Texto de lluvia incorrecto:** inspeccionar rainSeries, rainVote, timezone, horas de validez y punto medio; comprobar que se está usando la ubicación elegida.

**Barras de agua desproporcionadas:** verificar unidades mm/h frente a mm/día, escala común de cada gráfico y que los valores mayores al máximo aumenten la escala.

**Push no llega:** verificar permiso del navegador, suscripción actual, /push/config, /push/test, endpoint válido, clave pública, D1 y logs de runNotificationEngine. Que llegue con app cerrada no implica necesariamente que sobreviva a todas las políticas de ahorro de batería.

**Alertas no aparecen:** revisar /alerts/smn, estado de índice CAP y fuente SMN; jamás presentar “sin alertas” si la cobertura está caída.

## Validación de producción

Confirmar que la versión pública incluye el componente rainIntensity y la lógica de hora entre paréntesis. A 2026-12-25 la rama main referencia app.js?v=39 y caché clima-consenso-v34. La corrección de precisión (rama `fix/precision-consenso`) los lleva a app.js?v=40 y clima-consenso-v35, y la mejora de velocidad (rama `perf/carga-rapida`) a app.js?v=41 y clima-consenso-v36. Como el Service Worker sirve los activos versionados desde la caché, **cada cambio de JS o CSS exige subir su ?v= en index.html y en sw.js, además de CACHE**; si no, la PWA instalada sigue con el archivo anterior. Estos números son una foto histórica; consultar los actuales y avanzarlos en cambios futuros.
