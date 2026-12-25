# Clima — documentación maestra

**Corte documental:** 25 de diciembre de 2026.  
**Proyecto:** Clima by richardspulgar / Clima Consenso.  
**Repositorio:** https://github.com/roxkleis/clima-app  
**Aplicación:** https://roxkleis.github.io/clima-app/  
**Backend:** https://clima-consenso-smn.roxkleis.workers.dev  
**Rama de producción del frontend:** main.

Esta carpeta es el punto de entrada para continuar el desarrollo. Se redactó contrastando el código y el README disponibles en la rama main con el historial de decisiones del proyecto. No reemplaza la lectura de las fuentes actuales si se modifican después de esta fecha.

## Leer en este orden

1. [01_ESTADO_DEL_PRODUCTO.md](01_ESTADO_DEL_PRODUCTO.md): objetivos, pantalla y funciones implementadas.
2. [02_ARQUITECTURA.md](02_ARQUITECTURA.md): estructura, modelos, fuentes, Worker, almacenamiento y lógica meteorológica.
3. [03_OPERACION_Y_DESPLIEGUE.md](03_OPERACION_Y_DESPLIEGUE.md): cómo continuar, publicar y diagnosticar.
4. [04_HISTORIAL_DE_CAMBIOS.md](04_HISTORIAL_DE_CAMBIOS.md): evolución y decisiones.
5. [05_PENDIENTES_Y_ROADMAP.md](05_PENDIENTES_Y_ROADMAP.md): tareas abiertas y mejoras posibles.
6. [06_PRUEBAS_Y_VALIDACION.md](06_PRUEBAS_Y_VALIDACION.md): pruebas reproducibles y puntos de control.

## Resumen ejecutivo

Clima es una PWA meteorológica instalable en Android, con interfaz en español argentino. Usa ubicación GPS o ciudad elegida y consulta cuatro modelos (SMN/WRF, ECMWF, GFS, ICON). Presenta observación SMN cuando está disponible, consenso multimodelo, horas y días de pronóstico, próximo episodio de lluvia con hora estimada, intensidad y barras proporcionales, avisos oficiales del SMN, notificaciones Web Push y funciones de Gemini.

El usuario confirmó que la PWA se instala y recibe notificaciones automáticamente incluso sin estar abierta. Estos son resultados observados, no garantías universales en todos los dispositivos.

## Regla para nuevas sesiones

Antes de modificar: leer los seis documentos, revisar la rama main del repositorio, verificar los cambios recientes y probar con datos faltantes. No publicar afirmaciones de precisión meteorológica que el código no respalde. Diferenciar SIEMPRE intensidad meteorológica estimada de alerta oficial del SMN.

## Fuentes de verdad

- Código actual en main: referencia principal sobre comportamiento real.
- Este dossier: contexto y decisiones hasta el 25-12-2026.
- README.md del raíz: contexto histórico, pero incluye apartados de “próximos pasos” de una etapa anterior.
- Secreto de API y VAPID privado: **no** documentarlos ni copiarlos; revisar configuración segura de Cloudflare al desplegar.
