# 01 — Estado del producto y funcionalidades

**Fecha de referencia:** 2026-12-25.  
**Nombre visible:** Clima by richardspulgar.  
**Objetivo:** pronóstico meteorológico práctico, gratuito para el usuario e instalable en Android, con lectura rápida del tiempo actual y de la próxima lluvia, sustentado por varios modelos.

## Producto y experiencia de usuario

- Pantalla principal con ciudad/provincia, hora de actualización, botón **Cambiar ubicación**, temperatura, condición e ícono dinámico, sensación térmica y máximas/mínimas.
- Ubicación por GPS, búsqueda manual de ciudad, coordenadas y precisión de la consulta.
- Observación real de la estación SMN cercana cuando existe dato reciente (hasta 90 minutos de antigüedad y 50 km de distancia, desde app.js?v=40). Si no, temperatura estimada a partir del consenso de los modelos. No confundir temperatura observada con pronóstico.
- Cuando ningún modelo informa precipitación o condición, la app muestra “—” o “Condición no disponible”; no lo presenta como 0 mm ni como despejado.
- Cuatro fuentes: SMN/WRF Argentina, ECMWF, NOAA GFS y DWD ICON. Estado de modelos conectados; comparación por modelo y agrupación de temperaturas próximas.
- Previsión horaria (24 h en el código), previsión diaria de siete días, precipitación y métricas del ambiente.
- Interfaz oscura azulada, iconos meteorológicos, efectos visuales y adaptación a día/noche.
- PWA autónoma: manifiesto, iconos instalables, Service Worker, caché de activos y recuperación de pronóstico guardado cuando no hay conexión. Desde app.js?v=41 el pronóstico guardado (hasta 24 h) también se muestra al abrir, rotulado “Guardado el …”, mientras se actualiza; el pronóstico nuevo aparece en cuanto responde Open-Meteo y se completa con SMN.
- Alertas SMN para ubicación consultada (bloque diferenciado), consulta a Gemini para parte meteorológico, chat “Preguntale al clima” y apoyo para organizar el día.
- Preferencias de Web Push: alertas oficiales SMN, tormentas importantes, resumen matutino, resumen nocturno y máximo térmico, según funcionalidad del Worker.

## Aviso de próxima lluvia: comportamiento actual

El aviso examina las próximas 24 horas usando votos horarios de los modelos. Muestra una forma de mensaje como:

> Lluvia probable en aproximadamente 6 horas (13:00 h)

La hora entre paréntesis representa la hora civil local *aproximada* del intervalo de lluvia; no indica un minuto de inicio exacto. Se obtiene a partir del punto medio de una ventana horaria de pronóstico. El resultado depende de la zona horaria del dispositivo usado para mostrar la PWA; verificar esto si se consulta una ubicación de otra zona horaria.

Si el código detecta ausencia de lluvia con cobertura suficiente muestra “No hay lluvias previstas en las próximas 24 horas”; si existe desacuerdo, muestra incertidumbre.

## Intensidad y gráficos de precipitación

- Cuando hay episodio de lluvia con consenso suficiente, se añade un bloque de intensidad estimada en **mm/h**, nivel orientativo, votos favorables y barra visual.
- Umbrales horarios vigentes en el código: menos de 2 muy débil; 2–menos de 5 débil; 5–menos de 10 moderada; 10–menos de 20 fuerte; 20–menos de 40 muy fuerte; desde 40 torrencial. Son categorías visuales, **NO alertas oficiales**.
- Las barras de precipitación horaria tienen escala común mínima de 40 mm/h, extensible según el máximo observado en la ventana.
- Las barras diarias tienen escala independiente mínima de 50 mm/día, también extensible. Un valor diario de 20 mm **no equivale** a una intensidad de 20 mm/h.
- Los colores acompañan el nivel estimado y no reemplazan la información oficial de alertas/inundaciones.

## Notificaciones: confirmación real de usuario

- Instalación de PWA en Android: confirmada.
- Logo/icono personalizado: funcional en notificación observada.
- Push programado: confirmado con aplicación cerrada. Ejemplo observado: aviso de temperaturas de madrugada alrededor de las 20:00 para San Miguel.
- No se probó en esta documentación la entrega tras reinicio del teléfono o con todos los servicios del navegador detenidos.

## Alcances y límites

- El pronóstico no es una medición de lluvia en tiempo real y no garantiza precipitación a una hora exacta.
- Las fuentes modeladas pueden discrepar o fallar temporalmente.
- No se debe asumir una alerta oficial a partir de una cantidad fija de mm: la vulnerabilidad a anegamientos depende del lugar, drenaje, intensidad y antecedentes.
- El soporte de instalación, geolocalización, voz y Push depende del navegador, permisos y sistema operativo.
