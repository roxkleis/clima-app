# 06 — Plan de pruebas y criterios de aceptación

Este archivo permite hacer regresión con datos sintéticos y verificación en el sitio antes de publicar nuevos cambios.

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
- **No afirmado**: test visual completo en Android después de cada último cambio; cobertura de CI automática; certeza de cada pronóstico.

## Criterio de salida a producción

No marcar una función como terminada únicamente por compilar. Requiere, como mínimo: revisión de diff, prueba de sintaxis, casos de error/missing, comprobación en URL pública y, para UI/PWA/Push, validación real en Android.
