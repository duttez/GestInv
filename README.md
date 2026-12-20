# GestInv

**GestInv** es una aplicación pensada para llevar el control del restaurante desde el móvil o el ordenador, de forma rápida y en equipo.

Funciona incluso dentro de cámaras frigoríficas o sótanos sin cobertura: todo lo que apuntas se guarda al momento y, cuando vuelve la señal, se actualiza solo para el resto de compañeros.

---

## ¿Para qué sirve?

Desde la pantalla de inicio tienes tres herramientas:

- **📦 Inventario Mensual:** Para contar todo el género del mes partiendo de la hoja Excel mensual. Te deja buscar productos, filtrar por familia o por zona (Barra, Cocina, Congelador, Secos, etc.) y ver de un vistazo qué falta por contar.
- **🚚 Pedido Conway:** Para calcular cuánto conviene pedir partiendo del Excel de Conway. Solo tienes que anotar cuánto stock queda en el almacén y la app te dice al instante si conviene pedir y cuántas unidades redondeadas.
- **📋 Pedido Diario:** Una lista rápida con los productos de cada día para apuntar únicamente **Cajas** y **Unidades**, añadir o quitar artículos según haga falta y sacar el resumen diario.

---

## Guía paso a paso

### 1. Cómo iniciar sesión para trabajar en equipo

1. Pulsa el botón de la esquina superior derecha (**Iniciar sesión**).
2. Introduce el **correo electrónico** y la **contraseña** compartida del equipo.
3. Cuando el botón pase a verde (**Sincronizado**), todo lo que cuentes se compartirá en tiempo real con el resto de móviles conectados.

**¿No hay internet o prefieres usarla por tu cuenta?**  
Pulsa **Usar solo en local** en la ventana de inicio de sesión. Podrás cargar archivos, contar y exportar con normalidad desde tu propio móvil; lo que hagas se quedará guardado en ese dispositivo.

---

### 2. Cómo trabajar varios compañeros a la vez sin pisarse

- **Solo una persona sube el Excel:** Al empezar el Inventario Mensual o el Pedido Conway, **una sola persona** carga el archivo Excel. En el resto de móviles aparecerá un aviso ámbar diciendo que ya hay una sesión en marcha; el resto del equipo solo tiene que pulsar **Unirse a la sesión activa**.
- **Inventario y Conway a la vez:** Son independientes. Un compañero puede estar contando el **Inventario Mensual** mientras otro prepara el **Pedido Conway** al mismo tiempo sin molestarse.
- **Un producto en varias ubicaciones:** Si un artículo se guarda en dos o más sitios (por ejemplo, en *Barra* y en *Secos*), dentro de su ficha verás un botón para cada ubicación. Elige dónde estás contando y apunta lo que ves ahí: **la app suma el total de todas las ubicaciones sola** y evita que un compañero borre lo que contó otro.
- **Si se corta la conexión en una cámara:** Sigue contando con normalidad. No se pierde nada y los números se enviarán cuando el móvil recupere cobertura.
- **Cuándo y cómo cambiar de mes (o empezar otro archivo):** Mientras haya una sesión abierta no se puede subir un Excel encima por error. Cuando todo el equipo haya terminado y exportado el archivo del mes, pulsa **Finalizar sesión compartida** (en el aviso de la pantalla de inicio o en el icono de la papelera) y confirma. Se cerrará para todos los móviles y quedará libre para cargar el Excel del mes siguiente.

---

### 3. Cómo usar cada módulo de forma rápida

- **Inventario Mensual:**
  - Un producto se pone en **verde (Contado)** cuando todas sus casillas tienen número (si está en varias ubicaciones, cuando están todas rellenas).
  - Si solo tiene alguna casilla rellena, se marca en **naranja (Parcial)** y sigue apareciendo en la pestaña **Pendientes**.
  - Si encuentras un producto que no sale en la lista, pulsa **➕ Añadir**. Si su ubicación o nombre están mal, entra en la ficha y pulsa **✏️ Editar**.
- **Pedido Conway:**
  - Introduce únicamente el **Stock en almacén** de cada producto.
  - La app muestra en tiempo real el resultado y un aviso claro en la cabecera: **Se recomienda pedir: X** (en verde), **No se recomienda hacer pedido** (en rojo) o **Pedido: 0 / Pendiente**.
  - Si algún producto muestra el aviso naranja **⚠️ Sin coeficiente**, tócalo (o pulsa **✏️ Editar**) para indicar el dato que falta.
  - Usa **🧹 Limpiar** si quieres vaciar el stock de un producto concreto.
- **Pedido Diario:**
  - Apunta **Cajas** y **Unidades** en cada producto habitual del día.
  - Pulsa **➕ Añadir** para incluir artículos del catálogo o crear uno nuevo manual, y **✏️ Editar** para cambiar el nombre o quitar un producto de la lista diaria.
  - Al terminar el día puedes pulsar el icono de la papelera para dejar todas las casillas vacías listas para el día siguiente (la lista de productos se conserva).
- **Truco para contar más rápido:** Al tocar cualquier casilla numérica aparece abajo una barra con los botones **-10, -5, -1, +1, +5 y +10** para sumar o restar de un toque sin cerrar el teclado.

---

### 4. Cómo exportar el resultado en Excel o PDF

1. Al terminar, pulsa el botón inferior del color correspondiente:
   - **Verde** para exportar a **Excel**.
   - **Rojo** para exportar a **PDF**.
2. Si queda alguna casilla sin rellenar, la app te avisa antes y te deja elegir entre:
   - Ir a revisar lo que falta (**Pendientes**).
   - Rellenar lo vacío con **0** y exportar.
   - Exportar dejando esas casillas en blanco.
3. Si durante la sesión añadiste productos nuevos o cambiaste algún dato (como una ubicación o un coeficiente), te mostrará una lista rápida antes de continuar; al pulsar el botón azul (**📋 Copiar novedades y avisar**) se copia **toda la lista automáticamente al portapapeles** para pegarla directamente en el aviso o mensaje.
4. Al exportar, podrás guardar el archivo en el móvil o enviarlo directamente por WhatsApp o correo:
   - **Inventario Mensual:** `..._COMPLETADO.xlsx` / `..._COMPLETADO.pdf`.
   - **Pedido Conway:** `..._PEDIDO_CONWAY.xlsx` / `..._PEDIDO_CONWAY.pdf` (incluye la columna **Pedido recomendado**).
   - **Pedido Diario:** `PEDIDO_DIARIO_AAAA-MM-DD.xlsx` / `PEDIDO_DIARIO_AAAA-MM-DD.pdf`.

---

### 5. Cómo instalar GestInv en el móvil como aplicación

Así tendrás un icono directo en la pantalla de inicio y se abrirá a pantalla completa, igual que una app normal.

- **En Android (Chrome):**
  1. Abre GestInv en Chrome.
  2. Toca el menú de los **tres puntos (⋮)** arriba a la derecha.
  3. Pulsa **Añadir a pantalla de inicio** o **Instalar aplicación** y confirma.
- **En iPhone / iPad (Safari):**
  1. Abre GestInv en Safari.
  2. Toca el botón **Compartir** (el cuadrado con la flecha hacia arriba).
  3. Elige **Añadir a pantalla de inicio** y pulsa **Añadir**.

---

### 6. ¿Algo falla o falta un producto?

Pulsa el icono **✉️** en la parte superior de la app.

- Si hay productos nuevos, sin ubicación o sin coeficiente, aparecerá un botón para **copiar la lista** con un toque.
- Pulsa **Abrir página de avisos** (se abre en GitHub, sin necesidad de correo personal), escribe un título breve, pega el resumen si lo copiaste y pulsa el botón verde para enviarlo.

---

<details>
<summary><strong>Información técnica (solo para mantenimiento y despliegue)</strong></summary>

GestInv es una PWA estática servida sin paso de compilación (compatible con GitHub Pages o cualquier hosting HTTPS estático).

- `index.html`: estructura de la interfaz y modales.
- `styles.css`: estilos responsive con modo claro y oscuro.
- `catalog.json`: catálogo maestro unificado por código de artículo (ubicaciones, coeficientes y marca de inventario diario).
- `catalog.js`: carga y utilidades de consulta sobre `catalog.json`.
- `storage.js`: persistencia local y capa puente de datos.
- `firebase-sync.js`: integración de autenticación y sincronización en tiempo real con Firebase Auth y Firestore (persistencia offline nativa).
- `inventory.js`: lógica del módulo Inventario Mensual y exportación `_COMPLETADO.xlsx`.
- `conway.js`: lógica del módulo Pedido Conway (lectura de columna F, ignorando columna H) y exportación `_PEDIDO_CONWAY.xlsx`.
- `daily.js`: lógica del módulo Pedido Diario y exportación diaria `.xlsx`.
- `pdf-export.js`: generación de informes PDF con jsPDF y jspdf-autotable.
- `app.js`: orquestador de navegación, modales globales, tema y barra rápida.
- `manifest.json` y `sw.js`: metadatos PWA y caché offline (`gestinv-cache-v20`).

Las librerías externas (SheetJS, jsPDF, jspdf-autotable y Firebase compat) se cargan desde CDN y quedan cacheadas para permitir su uso sin conexión tras la primera visita.

</details>
