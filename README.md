# TudaGPX

Biblioteca geográfica y editor de rutas con React, Vite y Leaflet. Web privada en https://tudagpx.vercel.app con correo/contraseña y almacenamiento Neon. La modalidad local conserva los datos en IndexedDB, sin cuenta.

En la web, el trabajo se protege primero en este navegador y se sincronizan solo los cambios tras una pausa breve (3 segundos; máximo 15 segundos mientras sigues editando, más el tiempo de red). Espera a «Guardado en Neon» antes de continuar en otro dispositivo. La copia local evita descargar otra vez la biblioteca si la versión no ha cambiado. Solo se conserva el estado actual: biblioteca visible y trabajo abierto, sin papelera ni historial automático oculto. Los conflictos no se resuelven sobrescribiendo tu trabajo. Si aparece un error, descarga una copia antes de resolverlo o borrar datos del navegador.

## Biblioteca grande sin descargar todos los GPX

La web carga primero un catálogo ligero: nombres, metadatos y métricas, sin coordenadas ni previsualizaciones de los recorridos. El mapa empieza sin GPX dibujados. Al seleccionar uno en la lista o abrir su ficha obtiene su geometría completa y solo entonces lo muestra; no hay líneas grises ni una fase de trazado simplificado. Al deseleccionarlo desaparece. El visor no aplica la simplificación automática de líneas de Leaflet. Descargar GPX recupera los bytes originales de ese archivo. Filtrar y ordenar no descarga geometrías ni originales.

Cada original se conserva una sola vez en base64, sin duplicarlo como texto XML; la geometría completa queda separada para abrirla sin descargar el archivo. No se simplifican los originales ni las copias del editor. La caché temporal retiene como máximo ocho geometrías, no toda la biblioteca. Las copias JSON completas se preparan bajo petición, por recorrido, con originales y trabajo abierto, sin crear historial oculto. La carga se ha comprobado con 400 rutas sintéticas; seleccionar muchos recorridos simultáneamente sigue requiriendo cargar y dibujar sus puntos.

## Desnivel acumulado

La subida y la bajada se calculan con un filtro de altitud de 3 m: no se suma cada pequeña oscilación del GPS. Las subidas suaves se acumulan aunque cada paso mida menos de 3 m; cuando se confirma una subida se cuenta completa, sin restarle el umbral. Se reinicia el cálculo en cada tramo y cuando falta elevación, sin inventar alturas ni conectar huecos. El mismo cálculo se usa en listado, filtros, ficha, perfil y copias del editor. Los puntos, las alturas, la distancia y los bytes del GPX no se modifican; tampoco se simplifica el trazado o el gráfico.

Es una estimación filtrada, no una réplica del algoritmo de Garmin ni una corrección sobre un modelo de terreno. Garmin Connect puede usar el altímetro del dispositivo o su propio modelo de elevación: [fuente oficial](https://support.garmin.com/en-US/?faq=R4I5hFFcUk8gJPC4zi0Xv6). Para comprobar la aproximación hace falta comparar el mismo recorrido y la cifra que muestra Garmin.

## Abrir la aplicación

En este Mac, abre http://127.0.0.1:5173 en tu navegador habitual.

Si el servidor está detenido, haz doble clic en `Abrir TudaGPX.command`, dentro de esta carpeta. Se abrirán una ventana de Terminal y el navegador. Mantén esa ventana abierta mientras trabajas. No necesitas escribir comandos.

Usa siempre la misma dirección y navegador: los datos se guardan ahí, no se sincronizan entre navegadores. No uses una ventana privada para conservar trabajo. Los mapas necesitan internet.

## Primera prueba

La cabecera tiene dos pestañas:

- «Ver rutas»: biblioteca fija, con selector Rutas/Segmentos. Marca recorridos para superponerlos en colores y comparar sus perfiles. Busca por nombre y tipo de ciclismo; en «Más filtros» puedes limitar distancia, desnivel y recorridos que cruzan el mapa visible. Filtrar o cambiar de categoría no oculta los seleccionados. El botón con una diana sobre el mapa centra toda la selección, incluidas rutas y segmentos. Aquí no aparecen herramientas de edición ni el borrador. En móvil la biblioteca permanece visible debajo del mapa.
- «Editar»: sin biblioteca lateral, con todo el ancho disponible para el mapa. Recibe copias de la biblioteca mediante «Enviar al editor» desde el visor. También puedes arrastrar uno o varios GPX externos sobre su mapa: se abren solo para editar, sin añadirlos automáticamente a Rutas ni Segmentos. Se conserva la creación de trazados nuevos y el trabajo previo. Guardar ruta/segmento y Limpiar siguen en la barra superior.

Los módulos no comparten las capas de recorridos activos. Marcar, importar o pulsar una línea en el visor no carga nada en el editor. «Enviar al editor» abre una copia independiente y conserva el original; cada envío crea una copia nueva. «Importar GPX» en la cabecera y arrastrar sobre el visor añaden originales a la biblioteca. Arrastrar sobre el editor abre trabajo independiente sin modificar la biblioteca ni el archivo de tu ordenador. Sus tramos quedan agrupados por archivo y se añaden al trabajo existente; el lote admite deshacer.

Las rutas cargadas en el editor aparecen en botones de fondo sólido sobre un contenedor transparente al pie del mapa. Pulsa su nombre para activarla; puedes desplazarte si hay muchas o usar las flechas. Si un GPX tiene varios tramos, ocupa una sola pestaña; pulsa el tramo en el mapa para activarlo sin unirlos. Las líneas siempre son continuas, también en las copias inactivas. Inicio se marca con un cuadrado verde y play blanco; final, con un cuadrado rojo. La barra empieza por nuevo trazado y reúne herramientas, limpiar y guardados, con un separador antes de Guardar ruta. No hay botones de abrir biblioteca, información ni salir del editor. El cuadro de edición solo muestra «Seguir caminos»; su ayuda explica BRouter, y desmarcarlo retira el permiso y cancela cálculos.

El perfil inferior está disponible tanto en el visor como en el editor y se minimiza mediante el chevron de su borde. En el visor se superponen los perfiles de todas las rutas seleccionadas, con ejes comunes de distancia real y altitud. Cada perfil y sus datos de distancia/subida acumulada comparten el color de la ruta en el mapa. No se inventan elevaciones ni se conectan los huecos entre tramos.

Las tarjetas del listado muestran solo nombre, distancia, subida, casilla y color: sin estado, descripción ni acciones, aunque estén seleccionadas. Pulsa una para abrir su ficha individual. Los iconos de enviar al editor, descargar, editar datos y borrar están en la misma fila que Pendiente/Realizada, con ayuda al mantener el cursor. Borrar pide confirmación y elimina definitivamente el registro, sin papelera; las copias abiertas se conservan. Editar metadatos no cambia el GPX. La descarga mantiene el archivo guardado exacto salvo que uses expresamente Sobreescribir; los segmentos se serializan como GPX validado.

Cambiar entre pestañas conserva el borrador, historial, filtros y selecciones de la sesión, sin recrear el mapa. Al abrir o recargar, la página empieza siempre en «Ver rutas», aunque antes estuvieras editando. El borrador y la biblioteca se conservan: pulsa «Editar» para continuar. Los GPX externos también se recuperan como trabajo abierto, pero no aparecen en la biblioteca hasta guardarlos expresamente. Las superposiciones y filtros no se restauran tras cerrar o recargar.

1. Abre «Ver rutas» y elige Segmentos. Los datos de demostración son sintéticos y no deben seguirse en campo.
2. Cambia el mapa con el selector superior derecho: IGN Base, MTN, PNOA y OpenStreetMap.
3. Selecciona uno o varios segmentos para ver sus líneas y perfiles. El filtro de zona busca por intersección geográfica, sin alterar la selección.
4. Pulsa «Enviar al editor» en la ficha de un segmento. Trabajas sobre una copia, no sobre el original. Vuelve al visor para enviar más rutas o segmentos.
5. Edita directamente sobre el mapa: arrastra los puntos blancos para moverlos; arrastra los pequeños «+» para insertar nuevos puntos. Pulsa un punto (o haz clic derecho) para eliminarlo, dividir o marcar los límites de un recorte. La barra superior contiene lápiz, recorte, tijeras, deshacer y rehacer. El lápiz permite activar/desactivar la edición; no hay botón «Mover mapa».
6. El primer botón «+» inicia un trazado. En modo lápiz, pulsar el mapa prolonga el trazado activo. «Seguir caminos» y el permiso BRouter están activados inicialmente por petición del propietario. El perfil genérico trata por igual asfalto, pistas y senderos; puede incluir pasos peatonales y no garantiza ciclabilidad. Desmarca «Seguir caminos» para usar líneas rectas, retirar el permiso y cancelar cálculos pendientes; marcarlo de nuevo permite calcular. Los guardados crean copias con el nombre elegido. «Limpiar» vacía el mapa sin borrar la biblioteca y permite deshacer. El trabajo abierto se conserva al cambiar de pestaña o recargar.
7. El trabajo actual se guarda automáticamente, incluso incompleto. No se almacenan versiones automáticas anteriores. Los proyectos de copias JSON antiguas se recuperan como trazados visibles en el editor.
8. Guardar ruta/segmento comprueba automáticamente el GPX antes de pedir nombre. Si hay un error, informa y bloquea el guardado; si no, pide el nombre y crea una entrada nueva sin exigir aceptación de avisos. Cancelar el nombre no modifica la biblioteca. «Exportar a GPX» conserva su revisión y aceptación de advertencias antes de descargar. Se mantienen tramos separados sin inventar conexiones. Esta revisión básica no garantiza seguridad ni transitabilidad sobre el terreno.

Para añadir datos a tu biblioteca, pulsa «Importar GPX» o arrástralos sobre el mapa de «Ver rutas». Después abre su ficha y usa «Enviar al editor». Si solo quieres trabajar un archivo externo, abre «Editar» y arrástralo sobre su mapa: no entra en la biblioteca. Para incorporarlo más tarde, pulsa «Guardar ruta» o «Guardar segmento», valida y elige un nombre. El guardado automático protege el trabajo en curso, pero no añade rutas a la biblioteca. El icono «Descargar GPX» está en la ficha individual.

Para crear un segmento de una parte del recorrido, abre «Recortar trazado» en la barra del mapa. Ajusta Inicio y Final en su cuadro o arrastra sobre la franja del perfil inferior. El gráfico, distancia y subida siguen mostrando exclusivamente lo seleccionado. Los iconos «Guardar selección como segmento», «Aplicar recorte al borrador» y «Cancelar recorte» están arriba. Guardar valida antes de pedir nombre y añade un segmento sin recortar el borrador; aplicar cambia la copia y puede deshacerse; cancelar abandona la selección sin modificarla.

El lápiz permite desactivar la edición y ocultar su cuadro, manteniendo las herramientas. La biblioteca solo está en «Ver rutas», fija y sin controles para ocultarla. Deshacer: Ctrl/⌘ Z; rehacer: Ctrl/⌘ Mayús Z. Detalles: docs/EDITOR_VISUAL.md.

## Ficha individual, descripción y ordenación

Pulsa el nombre o el cuerpo de una ficha de ruta o segmento para abrir su pantalla individual: mapa y perfil únicamente de ese recorrido, descripción, estado y waypoints. «Volver a la biblioteca» recupera los filtros y selecciones de la sesión. También funcionan Atrás/Adelante y los enlaces privados `#recorrido/id`. La casilla de la lista sigue sirviendo solo para superponer recorridos y los botones mantienen sus acciones.

En la ficha, el icono «Editar datos» permite cambiar el nombre, marcar «Realizada», escribir descripción y autor y valorar las dificultades técnica y física. Ambas usan números del 1 al 5, de muy baja a muy alta, con escala verde–rojo y texto; «Sin valorar» no asigna una puntuación. Las mismas opciones están disponibles en rutas y segmentos antiguos. Confirma con «Guardar datos» o descarta con «Cancelar cambios». Las entradas sin estado y las nuevas rutas/segmentos empiezan pendientes. Estos metadatos no alteran los bytes ni los puntos del GPX.

El pequeño icono de ordenación junto a Rutas/Segmentos abre cuatro opciones: nombre A–Z, nombre Z–A, inclusión con antiguas primero o con recientes primero. Se recuerda una preferencia por categoría en ese navegador. La inclusión es el orden de llegada a la biblioteca, no la fecha grabada en el GPX. Ordenar no modifica los datos guardados, los colores ni la selección del mapa.

## Waypoints con descripción

En «Editar», activa un archivo y pulsa el icono «Añadir waypoint». Pulsa el lugar del mapa —también puede estar sobre la línea—, escribe una descripción y guarda; el nombre es opcional. No añade vértices al trazado ni llama a BRouter. Pulsa el marcador para ver su descripción y editarlo; borrarlo pide confirmación. Estas operaciones admiten deshacer/rehacer y se conservan en el trabajo abierto al recargar.

Los waypoints pertenecen al archivo completo, incluso si tiene varios tramos, y se guardan una sola vez en el GPX como puntos de interés independientes. Guardar ruta o segmento conserva sus anotaciones con una identidad nueva; la biblioteca y el GPX original de procedencia no cambian. En el visor y la ficha se pueden consultar, pero su edición requiere enviar una copia al editor. También se leen los waypoints que ya venían en GPX antiguos conservados.

Recortar conserva las anotaciones del archivo, aunque alguna quede fuera del trazado recortado. Dividir conserva una copia independiente de ellas en la nueva parte; unir reúne las anotaciones de los archivos elegidos. Puedes eliminar expresamente las que no necesites. Las copias JSON incluyen descripción, estado y waypoints.

## Sobreescribir un recorrido guardado

El icono «Sobreescribir ruta», inmediatamente a la derecha de «Guardar ruta» en el editor, sustituye el trazado, waypoints y GPX del recorrido del que procede la copia activa. Conserva su identidad, orden de inclusión, nombre y metadatos actuales. Antes valida el GPX y pide confirmación indicando el nombre del destino y que no se conserva una versión anterior. Cancelar no cambia datos. Los demás originales y las otras copias del editor no se modifican.

Un archivo externo o un trazado nuevo no tiene destino hasta que lo guardas como nueva ruta. Las partes separadas y archivos unidos también deben guardarse primero; una copia anterior a otra sobrescritura no puede pisar la versión más nueva. Si quieres conservar la anterior, descarga una copia antes. Esta acción es la excepción explícita a la protección de originales; Guardar ruta/segmento sigue creando una identidad nueva.

## Proteger el trabajo

El icono «Copias de seguridad» está en la cabecera; ya no hay un recuadro al pie de la biblioteca. «Descargar copia completa» guarda biblioteca actual, metadatos, GPX y trabajo abierto en un JSON descargado por ti, sin crear un archivo oculto en la aplicación. Hazlo periódicamente y antes de borrar datos del navegador. «Añadir copia de seguridad» incorpora los elementos y abre el trabajo recuperado con identidades nuevas; sus destinos de sobrescritura se remapean a las copias restauradas, nunca a originales ajenos. Los snapshots antiguos se abren en el editor, no se guardan ocultos.

No hay papelera ni historial persistente para deshacer una eliminación de biblioteca confirmada. Deshacer/rehacer del editor sigue disponible durante la sesión. Si quieres conservar una versión antigua, descárgala expresamente a tu ordenador.

## Límites de esta entrega

- La modalidad local y la web privada tienen almacenes separados; publicar una versión no migra ni sustituye bibliotecas. La web utiliza revisiones privadas en Neon; detalles en docs/DESPLIEGUE.md.
- Interacción visual inspirada en gpx.studio, no una réplica completa: faltan unión avanzada y variantes.
- Revisión básica: coordenadas, huecos entre elementos, elevación y aristas idénticas. No detecta todos los solapamientos ni garantiza el sentido correcto.
- Comparación por superposición de recorridos y perfiles de distancia real, con cifras y colores por ruta. El perfil no incluye zoom ni cálculo de pendientes.
- El cálculo por caminos requiere internet y está permitido por defecto, revocable en la sesión: envía coordenadas de las anclas locales a BRouter, no el GPX completo. La primera petición registra un perfil de cálculo sin datos personales en el mismo BRouter; se reutiliza temporalmente. El modo libre no utiliza ese servicio. Las elevaciones calculadas proceden de BRouter si están disponibles; en modo libre, mover un punto elimina su elevación anterior.
- BRouter sigue la red de OpenStreetMap, no las líneas dibujadas en las ortofotos PNOA. Puede no conocer un camino o sus restricciones actuales. Revisa siempre el resultado; no garantiza transitabilidad ni permiso de acceso. Si falla, se conserva el trazado anterior, sin sustituirlo automáticamente por rectas.
- Importación de hasta 25 MB por archivo. Catálogo web comprobado con 400 rutas; el rendimiento de superponer muchos trazados completos depende de sus puntos y del dispositivo.
- Supabase anterior aislado: no se activa ni en local ni en la web privada publicada.

## Desarrollo y verificación

Con Node.js compatible con Vite 8 (por ejemplo Node 22.12 o superior):

- `npm ci`: instalar dependencias del lockfile.
- `npm start`: servidor local estable y apertura del navegador.
- `npm run lint`: comprobaciones estáticas.
- `npm run build`: compilación de producción.
- `npm test`: pruebas reales de Chrome con Playwright. Usan Chrome instalado (`channel: chrome`); no descargan navegadores. La prueba cartográfica requiere internet y verifica imágenes cargadas de cada proveedor.

La entrada local está en src/LocalApp.jsx. El código anterior de Supabase permanece en el repositorio y en main. No se debe introducir una conexión de producción para probar la versión local.

Contexto persistente: .hermes.md. Decisiones y modelo: docs/ARQUITECTURA.md. Estado y prioridades: docs/PROGRESO.md.
