# 06 — Plan de pruebas y criterios de aceptación

Este archivo permite hacer regresión con datos sintéticos y verificación en el sitio antes de publicar nuevos cambios.

## Pruebas automáticas

Desde la raíz del repositorio, con Node 18 o superior:

```
node --check app.js
node --test tests/
python -m unittest discover -s tests -p "test_*.py"
```

La prueba de Python solo requiere numpy (scripts/smn_layout.py no importa las dependencias de NetCDF).

`tests/app-logic.test.mjs` usa solo `node:test` (sin dependencias ni package.json). Carga el app.js real en un contexto `vm` con un DOM mínimo simulado y prueba sus funciones con datos sintéticos de Open-Meteo y SMN. Casos cubiertos:

| Caso | Resultado esperado |
| --- | --- |
| Ningún modelo informa precipitación o código | consensusFor devuelve null; la UI muestra “—” / “Condición no disponible”, nunca 0 mm ni despejado. |
| Modelos con lluvia fuera del grupo térmico principal | La lluvia horaria y la actual se calculan con la mediana de todos los modelos. |
| Códigos de tiempo dispares | Mediana por severidad: [0, 61, 63] → 61; empate [0, 0, 61, 61] → 0; [0, 0, 0, 95] → 0. |
| Ícono diario | No depende del orden de los modelos (antes era el de GFS). |
| Acumulado diario ausente | precip null; con datos, mediana. |
| Aviso de próxima lluvia (regresión) | Tres modelos con lluvia → “Lluvia probable…”; todo seco → “No hay lluvias…”; uno solo → “Posible lluvia…”. |
| Observación SMN | Se usa con 30 min de antigüedad; se descarta con 120 min o a más de 50 km. |
| Carga con SMN lento (3,5 s) | A los 2,9 s ya muestra “3 MODELOS OK” sin publicar “ready”; al llegar SMN, “4 MODELOS OK” y un único “ready”. |
| Carga con fuentes rápidas | Un solo render final y un único “ready”, sin esperar la gracia. |
| Pronóstico guardado | Se muestra “GUARDADO” antes de que responda el GPS, sin publicar “saved”; luego se reemplaza por el pronóstico nuevo. |
| GPS | Primer intento con maximumAge de 10 minutos y baja precisión. |

Las pruebas de carga usan temporizadores reales (unos 6 s en total) con red, GPS y caché simulados.

`tests/worker-cache.test.mjs` importa worker/src/index.js real con un bucket R2 simulado, una Cache API que no guarda nada (el peor caso posible en workers.dev) y la red externa caída:

| Caso | Resultado esperado |
| --- | --- |
| Dos consultas al mismo punto de grilla | MISS y luego HIT-memory, sin lecturas nuevas a forecast.bin; `location` corresponde a cada pedido. |
| forecast.bin más nuevo que metadata.json | BYPASS en ambas consultas: no se cachea una posible mezcla de corridas. |
| Binario reemplazado a mitad de consulta | Falla `onlyIf`, se releen metadatos una vez y todos los puntos salen del binario nuevo. |
| Sin metadatos | 503 `{ error: "SMN data not available yet" }`, igual que antes. |
| /observation sin datos | 200 con `observation: null` y `reason`; la segunda consulta en la misma celda no vuelve a consultar al SMN. |

`tests/worker-point-layout.test.mjs` simula un R2 que sirve el mismo pronóstico con los dos ordenamientos (por lead y por punto):

| Caso | Resultado esperado |
| --- | --- |
| Mismo punto con cada binario | Cuerpo idéntico byte a byte; 67 lecturas con forecast.bin y 1 sola con forecast-point.bin, sin tocar forecast.bin. Los faltantes siguen como null. |
| Buenos Aires 6 h, Ushuaia 72 h, Jujuy 0 h | Mismo resultado con ambos binarios; una lectura cada uno. |
| Corrida referenciada ya borrada | Relee metadatos una vez y responde con la corrida nueva. |
| Segunda consulta | HIT-memory sin lecturas a R2. |

`tests/test_smn_runs.py` reproduce el incidente del 26/12:

- a las 02:23 UTC, con la corrida 00 en 7/73 horas, no la publica;
- a las 10:14 UTC, con 73 horas y publicada con 7, la vuelve a procesar.

También cubre una corrida nueva completa, una ya publicada, el regreso a la anterior completa mientras la nueva sube, la publicación parcial pasado el margen de 6 h y el caso sin publicación previa.

`tests/test_smn_layout.py` verifica la transposición (bloques que no dividen la grilla, un solo bloque, tamaño inconsistente) y que la limpieza conserve las dos corridas más recientes.

Si se agrega una función nueva a app.js, preferir declaraciones `function` (y no `const` con funciones flecha) para que las pruebas puedan accederla desde el contexto `vm`.

## Datos y lógica de lluvia

| Caso | Entrada | Resultado esperado |
| --- | --- | --- |
| Lluvia coincidente | 3–4 modelos con lluvia en la misma hora | Aviso de próxima lluvia, plazo, hora local y estimación mm/h. |
| Lluvia sin consenso | Solo un modelo pronostica lluvia | Mensaje de incertidumbre, no certeza mayoritaria. |
| Cero precipitación | Modelos con ceros válidos en las 24 h | Mensaje sin lluvia, si hay cobertura suficiente. |
| Faltan datos | Un modelo válido y varios ausentes | Mensaje de incertidumbre; no “no hay lluvia” categórico. |
| Temperatura bajo cero/nieve | Precipitación positiva con código de nieve | No etiquetar automáticamente como lluvia líquida. |
| Cambio GPS | Dos ciudades con pronóstico distinto | Todos los gráficos y mensajes responden a la nueva ubicación. |
| Hora del mensaje | Hora esperada alrededor de 13:00 | Texto contiene “(13:00 h)” y plazo aproximado coherente. |
| Cambio de día | Evento cruzando 23:00–00:00 | Hora y fecha de datos coherentes; sin saltos por timezone. |

## Escalas de agua

Los valores son ejemplos y el 100% depende del máximo del conjunto de horas/días:

| Mm/h en pronóstico horario | Escala si no existe un valor mayor | Altura aproximada |
| --- | --- | --- |
| 0 | 40 mm/h | 0% |
| 5 | 40 mm/h | 12,5% |
| 10 | 40 mm/h | 25% |
| 20 | 40 mm/h | 50% |
| 40 | 40 mm/h | 100% |
| 60 | 60 mm/h | 100% |

Para barras diarias el mínimo es 50 mm/día: 10 mm/día → 20%, 25 mm/día → 50%, 50 mm/día → 100%, **si ningún día tiene más lluvia**.

Verificar que etiquetas y colores no se interpreten como umbrales oficiales.

## Interfaz y PWA

- [ ] Móvil Android: instalación desde botón, apertura en modo standalone y logo correcto.
- [ ] Vista 320 px, 360 px y pantallas mayores: sin solapes, textos largos ni scroll inesperado.
- [ ] Lector de pantalla: periodo “mm/h”, métrica de intensidad e información de consenso comprensible.
- [ ] Modificar ubicación: nombre, coordenadas, modelos, aviso y gráficos cambian juntos.
- [ ] Simular error en un modelo, error en todos, fallo de GPS, sin conexión e información guardada.
- [ ] Verificar actualización de archivos al instalar nueva versión del Service Worker.
- [ ] Prueba Web Push con app cerrada; no revelar endpoints de suscripción.
- [ ] Alertas SMN: alertas reales y “fuente no disponible” claramente distintos.
- [ ] Gemini: sin clave/cuota, errores controlados, app climática principal sigue funcionando.

## Validaciones realizadas anteriormente

- 30/11/2026: sintaxis del app.js y pruebas de lógica con datos sintéticos para lluvia coincidente, incertidumbre y escala extrema; integración a main mediante PR #3.
- 30/11/2026: comprobación de nuevo bloque HTML servido públicamente tras publicación, con parámetro anticaché.
- 01/12/2026: sintaxis app.js y prueba de formato horario para Buenos Aires; publicación en main.
- 12/11/2026: el usuario confirmó notificación automática con la app cerrada.
- 25/12/2026 (rama fix/precision-consenso, app.js?v=40):
  - `node --test tests/`: 13/13 correctos, de los cuales 10 fallaban con el app.js anterior y documentaban los errores corregidos;
  - `node --check` de app.js;
  - render completo (renderMain, hourlyForecast, dailyForecast, rainOutlook) con datos reales de los cuatro modelos para Buenos Aires, sin excepciones, comparado con la versión anterior.

  Falta la validación visual en Android tras publicar.
- 25/12/2026 (rama perf/carga-rapida, app.js?v=41, caché v36):
  - `node --test tests/`: 17/17 correctos. Los casos de carga fallan con la v40 en tres de cuatro casos;
  - `node --check` de app.js y sw.js;
  - medición con red real (Buenos Aires, sin guardado): primer pronóstico a los 2,4–2,6 s contra 2,8–3,7 s de la v40.

  No probado: el Service Worker en un navegador real ni la apertura en Android.
- 25/12/2026 (rama perf/worker-cache):
  - tests/worker-cache.test.mjs: 6/6;
  - `node --check` de worker/src;
  - comparación con la versión anterior del Worker sobre el mismo R2 simulado: cuerpo de /forecast idéntico (9672 bytes).

  No probado antes del despliegue: R2 y Cache API reales. Verificar tras publicar con `X-Clima-Cache` y midiendo tiempos.
- 25/12/2026, tras publicar b749ca6 (Deploy SMN Worker: success):
  - la Cache API sí funciona en workers.dev (aparecen respuestas HIT-edge);
  - `/forecast` en Buenos Aires: sin caché 2,8–3,1 s (antes 2,3–3,3 s); con caché 0,1–0,8 s;
  - en Córdoba, la primera consulta sin caché tardó 5,4 s;
  - los pedidos alternan entre los centros de datos GRU y EZE, cada uno con su propia caché, así que las primeras consultas de un punto pueden dar MISS más de una vez;
  - `/observation` responde 200 con `observation: null` (antes 500) y se cachea.
- 25/12/2026 (rama perf/forecast-por-punto):
  - `node --test tests/`: 27/27;
  - Python: 6/6;
  - `node --check` de worker/src y `py_compile` de los scripts;
  - cruce entre lenguajes: smn_layout.py generó un forecast-point.bin real desde un forecast.bin de 73 leads × 3600 puntos. Leído por el Worker en cuatro puntos, el cuerpo fue idéntico al del binario por lead (67 lecturas → 1);
  - el Worker publicado (b749ca6) y el nuevo dan el mismo cuerpo con forecast.bin.

  No probado antes de publicar: el workflow con datos reales del SMN, la subida a R2 de ~1 GB extra ni los permisos del token para listar y borrar corridas viejas. Si faltan, la limpieza solo deja un aviso.
- 26/12/2026, verificación de la corrida nueva:
  - el Worker servía 2026122600 con una sola hora: la corrida se publicó incompleta, a las 02:23 UTC;
  - log de la ejecución de las 02:23 UTC (leído con GitHub CLI, ya autenticado): “Selected latest run: 2026122600 UTC with 2 hourly files”. El SMN había subido solo los leads 0 y 6, fuera de orden;
  - ejecución programada de las 16:29 UTC (script nuevo): corrida 2026122612 con 73 leads y 868,7 MiB, procesada en 81 s, sin “WARNING”. No borró nada porque solo había dos corridas en smn/runs/;
  - `/forecast` con MISS en cuatro puntos nunca consultados: 0,57–1,4 s (antes 2,5–5,4 s). Con caché: 0,15 s. Devuelve 68 horas de la corrida 2026122612. El binario por punto funciona en producción.
  - pendiente: ver un “Deleted old run object” cuando haya una tercera corrida, para confirmar el permiso de borrado del token de R2.
- 26/12/2026 (rama fix/smn-corrida-incompleta):
  - Python 14/14;
  - Node 27/27, después de corregir una prueba que fallaba entre el minuto 30 y el 59 de cada hora;
  - `py_compile` de los scripts.
- **No afirmado**: test visual completo en Android después de cada último cambio; cobertura de CI automática; certeza de cada pronóstico.

## Criterio de salida a producción

No marcar una función como terminada únicamente por compilar. Requiere, como mínimo: revisión de diff, prueba de sintaxis, casos de error/missing, comprobación en URL pública y, para UI/PWA/Push, validación real en Android.
