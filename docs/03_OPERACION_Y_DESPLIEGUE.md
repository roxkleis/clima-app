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
4. Probar sintaxis JavaScript y casos funcionales con datos sintéticos/ausentes.
5. Si cambia app.js o CSS, actualizar las versiones de consulta en index.html y su lista precache en sw.js.
6. Incrementar la versión CACHE del Service Worker cuando cambien los activos que se desean renovar.
7. Abrir PR, revisar diff, fusionar a main y comprobar que Pages sirve el HTML/CSS/JS nuevos.
8. Validar en Android instalado, incluyendo cierres de app, cambios de ubicación, modo offline, alertas y visualización en pantalla pequeña.
9. Actualizar historial y pendientes en esta carpeta.

**Importante:** el merge de GitHub no equivale por sí solo a una verificación de la publicación. Confirmar con la URL pública; si hay caché, usar una URL con parámetro de versión para diagnóstico.

## Worker y persistencia

- Antes de desplegar el Worker, verificar bindings de Cloudflare R2 (SMN_DATA) y D1 (DB), crons, permisos, y secretos necesarios.
- El README histórico menciona migraciones de D1, incluida 0003_gemini_quota_cache.sql y 0004_smn_cap_index.sql, y una ALTER para night_minimum. Confirmar esquema real y migraciones aplicadas; no repetir ciegamente.
- No registrar suscripciones Web Push, endpoints privados, claves VAPID privadas, token de Gemini ni datos sensibles de usuarios.
- Confirmar que la fuente de datos WRF sigue actualizándose: el Worker lee forecast.bin y metadata.json, pero su pipeline de carga puede estar en otro archivo o servicio.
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

Confirmar que la versión pública incluye el componente rainIntensity y la lógica de hora entre paréntesis. A 2026-12-25 la rama main referencia app.js?v=39 y caché clima-consenso-v34. Estos números son una foto histórica; avanzar los números en cambios futuros.
