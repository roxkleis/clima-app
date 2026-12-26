# 05 — Pendientes, riesgos y continuidad

Lista priorizada para retomar tareas. Los elementos “por validar” pueden existir parcialmente; revisar el código actual y dispositivo antes de marcarlos terminados.

## Prioridad alta: exactitud y seguridad meteorológica

- [ ] **Auditar consenso de lluvia.** El código considera suficiente wet >= 2 y wet > dry. Si solo dos modelos informan lluvia y los otros dos carecen de datos, puede mostrar “probable”. Decidir y documentar si el producto exige al menos 3 de 4 o mayoría de modelos realmente válidos, y cómo comunicar incertidumbre.
- [ ] **Verificar semántica temporal del WRF y Open-Meteo.** Confirmar que los acumulados de precipitación pertenecen a la ventana horaria correctamente y que no hay desplazamientos por DST/zona horaria.
- [ ] **Hora del evento para ciudades fuera de Argentina.** El formato actual usa zona horaria del dispositivo en lugar de forzar la zona horaria de la ubicación pronosticada. Mejorar si se amplía cobertura internacional.
- [ ] **Validación de intensidad mm/h.** Comprobar datos WRF, agregación entre modelos y clasificación de llovizna/lluvia/nieve con ejemplos reales; considerar presentación de rango e incertidumbre.
- [ ] **Explicar claramente “consenso dividido 2/2”.** Verificar si representa agrupación por tolerancia y que el usuario entienda por qué valores distintos pueden coincidir en una banda.
- [ ] **No confundir alerta oficial SMN con riesgo estimado de anegamiento.** Probar casos con fuentes CAP ausentes o cobertura parcial.

## Prioridad media: GPS y transparencia

- [ ] **Puntos reales de grilla:** mostrar para cada modelo coordenadas del centro de celda, resolución y distancia real a GPS cuando el proveedor entregue puntos verificables. No inventar coordenadas a partir de índices x/y.
- [ ] **Mostrar disponibilidad por modelo en cada métrica.** Distinguir datos faltantes, cero lluvia y observación medida. Avance 25/12 (v40): la lluvia actual y la diaria sin datos se muestran “—” y la condición sin códigos como “Condición no disponible”; falta exponer qué modelos aportan cada métrica.
- [ ] **Revisar escala visual del agua:** test con 0, 0.1, 2, 5, 10, 15, 20, 40, 60 y 100 mm/h; para acumulado diario, probar 10–100 mm/día.
- [ ] **Accesibilidad:** lector de pantalla para escalas y estados, contraste de categorías, movimiento reducido y pantallas de 320–360 px.
- [ ] **Escenario offline:** asegurar que una previsión vieja siempre indique su fecha, no parezca dato en tiempo real y no muestre alertas vigentes sin consulta fresca.

## Prioridad media: operaciones y observabilidad

- [ ] **Tests automáticos** para rainOutlookDetails, rainVote, consensusFor, escalas, timezone y manejo de ausencias. Avance 25/12: tests/app-logic.test.mjs (node:test, sin dependencias) cubre consensusFor, representativeWeatherCode, hourlyForecast, dailyForecast, ausencias, regresión de rainOutlookDetails y antigüedad de la observación. Falta: escalas, cambio de día y zona horaria, y ejecutarlos en CI.
- [ ] **Proceso de despliegue** documentado con CI/Pages y verificación posterior automática. Avance 25/12: el despliegue automático del Worker y la carga WRF quedaron documentados en 03; falta la verificación posterior automática y evaluar si conviene exigir aprobación (por ejemplo, un *environment* protegido) antes de desplegar el Worker.
- [ ] **Auditar seguridad** de CORS, endpoints públicos, protección de secretos, cuotas de Gemini y retención D1.
- [ ] **Revisar los cron** del Worker y el estado de sincronización de la grilla SMN en R2. Observado el 25/12: el cron horario de smn-wrf.yml corrió con intervalos de 5–7 h; evaluar si el WRF llega con la frescura esperada.
- [ ] **Pruebas Push reales** Android después de reiniciar, en modo ahorro de batería y sin app abierta.
- [ ] **Controlar cache** para que cambios PWA no demoren o requieran reinstalación. Avance 25/12 (caché v36): activos versionados desde caché y página principal desde la red con respaldo a los 3 s; verificar en Android que una publicación nueva se toma en la primera o segunda apertura.
- [ ] **Velocidad, siguiente etapa (Worker):** `/forecast` hace unas 68 lecturas a R2 por consulta (2–7 s medidos). Avance 25/12 (rama perf/worker-cache): caché por punto de grilla y corrida, y `/observation` cacheado, que responde 200 sin datos. Queda abierto:
  - ~~verificar con `X-Clima-Cache` si la Cache API funciona en workers.dev~~: verificado el 25/12, funciona (HIT-edge), con caché separada por centro de datos (GRU/EZE). Publicado en main b749ca6;
  - **reordenar forecast.bin por punto** (scripts/preprocess_smn_wrf.py + Worker) para que una consulta sin caché sea una sola lectura. Avance 25/12, rama perf/forecast-por-punto: segundo objeto `smn/runs/{runId}/forecast-point.bin` referenciado desde metadata.json, que además resuelve la publicación no atómica. Pendiente:
    - publicado en main 220d03b el 25/12, con el Worker desplegado sin errores. La corrida 00 UTC del 26/12 se publicó incompleta (ver el incidente en 04); el arreglo está en la rama fix/smn-corrida-incompleta. Verificado el 26/12 con la corrida 2026122612: workflow con éxito, sin aviso de limpieza, MISS en 0,57–1,4 s. Falta confirmar el borrado de corridas viejas (“Deleted old run object”) cuando haya una tercera. Checklist original:
      - workflow SMN WRF con éxito;
      - subida de `smn/runs/2026122600/forecast-point.bin`;
      - ausencia del aviso “could not clean old runs”;
      - `/forecast` con MISS en menos de 1 s;
    - más adelante, dejar de publicar forecast.bin por lead (~1 GB por corrida) cuando el camino nuevo esté comprobado.

## Posibles mejoras futuras

- [ ] En el aviso de lluvia, mostrar intervalos de inicio plausibles y probabilidad cuando el modelo la ofrezca.
- [ ] Opcional: niveles locales de anegamiento basados en datos municipales/topografía, rotulados como estimación y separados del SMN.
- [ ] Historial de precisión real por modelo, comparando contra observaciones con permisos y calidad de datos adecuados.
- [ ] Mejorar trazabilidad de “qué modelos coinciden” y cómo se calculó el valor comunicado.

## Primera tarea para la próxima sesión

1. Abrir docs/README.md.
2. Revisar rama main y los commits posteriores a la fecha de este dossier.
3. Elegir **una sola** mejora de la lista y escribir criterios de aceptación.
4. Hacer modificación mínima, tests, revisión de UI Android y publicación verificada.
5. Actualizar docs/04_HISTORIAL_DE_CAMBIOS.md y este archivo.

## Estado de validaciones a 2026-12-25

Confirmado por usuario: instalación PWA y notificación en segundo plano. Confirmado por inspección de código: existencia de cuatro modelos, lógica de lluvia, intensidad, hora, avisos, integración Gemini y Worker. No se realizó auditoría end-to-end ni pruebas de precisión meteorológica con observación real al redactar este dossier.
