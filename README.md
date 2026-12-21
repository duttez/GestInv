# GestInv (GestInv v4.3.4)

**GestInv** es una aplicación pensada para llevar el control del restaurante desde el móvil o el ordenador, de forma rápida y en equipo.

Funciona incluso dentro de cámaras frigoríficas o sótanos sin cobertura: todo lo que apuntas se guarda al momento y, cuando vuelve la señal, se actualiza solo para el resto de compañeros.

---

## ¿Para qué sirve?

Desde la pantalla de inicio tienes tres herramientas:

- **📦 Inventario Mensual:** Para contar todo el género del mes partiendo de la hoja Excel mensual. Te deja buscar productos, filtrar por familia o por zona (Barra, Cocina, Congelador, Secos, etc.) y ver de un vistazo qué falta por contar.
- **🚚 Pedido Conway:** Para calcular cuánto conviene pedir partiendo del Excel de Conway. Solo tienes que anotar cuánto stock queda en el almacén y la app te dice al instante si conviene pedir y cuántas unidades redondeadas.
- **📋 Conteo Diario:** Una lista rápida con los productos de cada día para apuntar únicamente **Cajas** y **Unidades**, añadir, modificar o quitar artículos según haga falta y sacar el resumen diario.

---

## Guía paso a paso

### 1. Cómo instalar GestInv en el móvil como aplicación (PWA)

Así tendrás un icono directo en la pantalla de inicio y se abrirá a pantalla completa, igual que una app normal.

- **En Android (Chrome / Brave):**
  1. Abre GestInv en Chrome o Brave.
  2. Toca el menú de los **tres puntos (⋮)** arriba a la derecha.
  3. Pulsa **Instalar aplicación** o **Añadir a pantalla de inicio** y confirma.
- **En iOS / iPhone (Safari):**
  1. Abre GestInv en Safari.
  2. Toca el botón **Compartir** (el cuadrado con la flecha hacia arriba).
  3. Elige **Añadir a pantalla de inicio** y pulsa **Añadir**.

---

### 2. Cómo iniciar sesión para trabajar en equipo

1. Pulsa el botón de la esquina superior derecha (**Iniciar sesión**).
2. Introduce el **correo electrónico** y la **contraseña** compartida del equipo.
3. Cuando el botón pase a verde (**Sincronizado**), todo lo que cuentes se compartirá en tiempo real con el resto de móviles conectados.

**¿No hay internet o prefieres usarla por tu cuenta?**  
Pulsa **Usar solo en local** en la ventana de inicio de sesión. Podrás cargar archivos, contar y exportar con normalidad desde tu propio móvil; lo que hagas se quedará guardado en ese dispositivo.

---

### 3. Cómo trabajar varios compañeros a la vez sin pisarse

- **Solo una persona sube el Excel:** Al empezar el Inventario Mensual o el Pedido Conway, **una sola persona** carga el archivo Excel. En el resto de móviles aparecerá un aviso ámbar diciendo que ya hay una sesión en marcha; el resto del equipo solo tiene que pulsar **Unirse a la sesión activa**.
- **Inventario y Conway a la vez:** Son independientes. Un compañero puede estar contando el **Inventario Mensual** mientras otro prepara el **Pedido Conway** al mismo tiempo sin molestarse.
- **Un producto en varias ubicaciones:** Si un artículo se guarda en dos o más sitios (por ejemplo, en *Barra* y en *Secos*), dentro de su ficha verás un botón para cada ubicación. Elige dónde estás contando y apunta lo que ves ahí: **la app suma el total de todas las ubicaciones sola** y evita que un compañero borre lo que contó otro.
- **Si se corta la conexión en una cámara:** Sigue contando con normalidad. No se pierde nada y los números se enviarán cuando el móvil recupere cobertura.
- **Cuándo y cómo cambiar de mes (o empezar otro archivo):** Mientras haya una sesión abierta no se puede subir un Excel encima por error. Cuando todo el equipo haya terminado y exportado el archivo del mes, pulsa **Finalizar sesión compartida** (en el aviso de la pantalla de inicio o en el icono de la papelera) y confirma. Se cerrará para todos los móviles y quedará libre para cargar el Excel del mes siguiente.

---

### 4. Formato obligatorio del Excel de Inventario Mensual

El archivo Excel de **Inventario Mensual** **es aportado por uno de los supervisores de la empresa** y debe tener exactamente este formato:

- **Fila 1:** encabezados con los nombres de los campos.
- **Columnas A a F:** `Cód. Artículo`, `Nombre artículo`, `Familia`, `SubFamilia`, `Cód. Barras` y `Localización`.
- **A partir de la columna G:** organizadas por pares de `Cantidad` y `Unidad`.

> **Importante:** cualquier otro formato distinto no será leído ni entendido por la app.

---

### 5. Cómo obtener el Excel de Pedido Conway

1. Acceder a [https://burgerking.storesace.com/](https://burgerking.storesace.com/) e iniciar sesión con el usuario y la contraseña facilitados por la empresa.
2. En el menú de la izquierda, ir a **Informes / Ventas / Artículos / Consumo Teórico**.
3. Filtrar por el **rango de fechas**.
4. Pulsar **Exportar / Excel**.

---

### 6. Cómo usar cada módulo de forma rápida

#### 📦 Inventario Mensual
- Un producto se pone en **verde (Contado)** cuando todas sus casillas tienen número (si está en varias ubicaciones, cuando están todas rellenas).
- Si solo tiene alguna casilla rellena, se marca en **naranja (Parcial)** y sigue apareciendo en la pestaña **Pendientes**.
- Si encuentras un producto que no sale en la lista, pulsa **➕ Añadir**. Si su ubicación o nombre están mal, entra en la ficha y pulsa **✏️ Editar**.
- Los decimales se muestran con **coma (`,`)** en formato español y al escribir puedes introducir tanto coma como punto.

#### 🚚 Pedido Conway
- Introduce únicamente el **Stock en almacén** de cada producto (con coma o punto decimal).
- La app muestra al instante **Se recomienda pedir: X** (en verde), **No se recomienda hacer pedido** (en rojo) o **Pedido: 0 / Pendiente**.
- Si algún producto muestra el aviso naranja **⚠️ Sin coeficiente**, tócalo (o pulsa **✏️ Editar**) para indicar el dato que falta. También puedes pulsar el aviso superior amarillo para copiar toda la lista sin coeficiente y avisar al desarrollador.
- Puedes **modificar** cualquier producto con **✏️ Editar** (nombre, cantidad total, coeficiente y stock en almacén) y vaciar su stock con **🧹 Limpiar**. *(Nota: añadir o quitar artículos de forma manual no está disponible actualmente en Pedido Conway; los artículos se cargan desde el Excel de origen.)*

#### 📋 Conteo Diario
- Apunta **Cajas** y **Unidades** en cada producto habitual del día (escribiendo en la casilla o con los botones **−** y **+**).
- **Se pueden añadir, quitar o modificar productos** cuando se necesite: pulsa **➕ Añadir** para incluir artículos del catálogo o crear uno nuevo manual, **✏️ Editar** para cambiar el nombre (o código en artículos manuales) y **🚫 Quitar / 🗑️ Eliminar** para sacarlo de la lista.
- Al terminar el día puedes pulsar el icono de la papelera (**🗑️**) o **🧹 Limpiar conteo** para dejar todas las casillas vacías listas para el día siguiente (la lista de productos se conserva).

---

### 7. Barra rápida y filtros

- **Barra de ajuste rápido en tarjeta:** al tocar cualquier casilla numérica aparece dentro de la tarjeta activa (justo encima de los botones de acción) la barra con los botones **-10, -5, -1, +1, +5 y +10** para sumar o restar de un toque sin cerrar el teclado (mínimo 0).
- **Buscador superior:** filtra por nombre, código o ingrediente según la pantalla activa.
- **Filtros de Familia y Lugar (Inventario Mensual):** permiten trabajar por categoría o zona concreta.
- **Pestañas de estado:** alterna entre **Todos**, **Pendientes** y **Contados** (o **Calculados** en Conway).
- **Botones − / + en Conteo Diario:** permiten sumar o restar cajas y unidades con un toque desde la propia tarjeta.

---

### 8. Exportación en Excel o PDF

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
   - **Conteo Diario:** `CONTEO_DIARIO_AAAA-MM-DD.xlsx` / `CONTEO_DIARIO_AAAA-MM-DD.pdf`.

---

### 9. Iconos de la barra superior y soporte

- **🗑️ Papelera:** en **Conteo Diario** vacía los números (*Cajas* y *Unidades*) conservando la lista de productos. En **Inventario Mensual** o **Pedido Conway**, si estás sincronizado con conexión, abre el aviso para finalizar la sesión compartida en todos los dispositivos; en modo local o sin conexión borra la sesión guardada en ese móvil.
- **☀️ / 🌙 Modo claro y oscuro:** permite cambiar el tema manualmente y **también se adapta automáticamente al modo del dispositivo** si no has fijado uno.
- **✉️ Contacto con el desarrollador:** sirve para enviar avisos de fallos, productos nuevos o sugerencias de mejora (sin necesitar usar tu correo personal). Si hay productos nuevos, sin ubicación o sin coeficiente, muestra un botón para **copiar la lista** con un toque. Al pulsar **Enviar aviso o mejora** se abrirá una página de **GitHub**:
  1. **Iniciar sesión:** si no tienes sesión iniciada, te pedirá entrar en GitHub (*Sign in to GitHub*); puedes entrar directamente con tu cuenta de Google pulsando **`Continue with Google`** (o **`Continue with Apple`** si usas iPhone).
  2. **Escribir el aviso (*Create new issue*):**
     - En **`Add a title`** (arriba), escribe un título corto que resuma el aviso (por ejemplo: *Productos nuevos en inventario* o *Fallo en coeficiente Conway*).
     - En **`Add a description`** (recuadro grande de abajo), pega lo que se haya copiado al portapapeles (si vienes de un aviso de novedades o de falta de coeficiente) y explica brevemente qué hay que modificar.
     - Por último, pulsa el botón verde **`Create`** (abajo a la derecha) para enviarlo.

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
- `daily.js`: lógica del módulo Conteo Diario y exportación diaria `.xlsx`.
- `pdf-export.js`: generación de informes PDF con jsPDF y jspdf-autotable.
- `app.js`: orquestador de navegación, modales globales, tema, formato numérico español y barra rápida.
- `version.json`: manifiesto de versión obligatoria comprobado en red para bloquear clientes cacheados obsoletos.
- `manifest.json` y `sw.js`: metadatos PWA y caché offline (`gestinv-cache-v30`).

Las librerías externas (SheetJS, jsPDF, jspdf-autotable y Firebase compat) y los iconos de la aplicación se sirven en local desde `./vendor/` y `./assets/` y quedan precacheados en `sw.js` para permitir su uso sin conexión.

</details>
