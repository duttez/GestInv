# 📦 GestInv 2.0 · Control de Inventario y Pedido Conway (PWA)

Aplicación web progresiva (**PWA**) diseñada para realizar el conteo de inventario mensual y el cálculo de pedidos Conway de un restaurante directamente desde el teléfono móvil (**Android**, **iOS** o navegador web) **100 % en local y sin necesidad de conexión a internet**.

---

## ✨ Características principales

- **🔒 100 % Local y Offline:** Todos los datos se procesan en el navegador del dispositivo mediante [SheetJS](https://sheetjs.com/) y se guardan automáticamente en `localStorage`. Funciona dentro de cámaras frigoríficas o almacenes sin cobertura.
- **📚 Catálogo central (`catalog.js`):** Reúne los diccionarios predefinidos `DEFAULT_LOCATIONS` (**198 entradas** de ubicaciones por código de artículo) y `DEFAULT_COEFFICIENTS` (**133 entradas** de coeficientes para Pedido Conway), junto con las utilidades de normalización de zonas.
- **🏠 Pantalla de inicio con selector de modo:**
  - **📦 Inventario Mensual (`.xlsx`):** Lectura dinámica de artículos, familias, ubicaciones y parejas de columnas `Cantidad` + `Unidad`.
  - **🚚 Pedido Conway (`.xlsx`):** Lectura de filas `Ingrediente - ...` (columna A) y `Cantidad total` (columna F), **ignorando por completo la columna H**. Extrae el código entre paréntesis del ingrediente para obtener su coeficiente desde `DEFAULT_COEFFICIENTS`, calcula `Necesidad = Cantidad total / Coeficiente` y `Resultado total = Necesidad - Stock en almacén` redondeados a **2 decimales** (`round2`), y avisa mediante un banner superior y el distintivo **`⚠️ Sin coeficiente`** si falta el coeficiente o vale `0`.
- **🚚 Interfaz de tarjetas Conway:**
  - Cabecera horizontal con el resumen de datos y un **botón dinámico de estado**: **`Se recomienda pedir: X`** (verde, redondeando hacia arriba con `Math.ceil` si es `> 0`), **`No se recomienda hacer pedido`** (rojo, si es `< 0`), **`Pedido: 0`** (si vale `0`), **`Pendiente`** (si falta stock) o **`⚠️ Sin coeficiente`** (si falta coeficiente o vale `0`).
  - Fila de cálculo con la caja **`Resultado total`** igualada en tamaño y alineación a **`Stock en almacén`** (con su etiqueta superior).
  - Botones de acción rápida **`🧹 Limpiar`** (borra el stock introducido) y **`✏️ Editar`** (permite modificar ingrediente, cantidad total, coeficiente y stock).
- **✅ Estados reales en Inventario:**
  - **Contados (verde):** Solo cuando **todas** las casillas de formato del producto tienen un valor numérico válido.
  - **Parciales (naranja):** Tienen al menos 1 casilla rellena pero les falta alguna; siguen apareciendo en la pestaña **Pendientes**.
  - **Pendientes (neutro):** Sin ninguna casilla rellena.
- **📍 Ubicaciones predefinidas y filtro por Lugar:**
  - Diccionario integrado `DEFAULT_LOCATIONS` en `catalog.js` con **198 códigos** mapeados.
  - Los artículos nuevos sin localización aparecen como **`Sin asignar`** con distintivo visual.
  - Filtro individual por zona (`Apex`, `Barra`, `Cocina`, `Congelador`, `Delivery`, `Nevera`, `Oficina`, `Secos`, `Sótano`, `Sin asignar`) que detecta ubicaciones múltiples separadas por `" / "`.
- **⚡ Barra rápida (`-10`, `-5`, `-1`, `+1`, `+5`, `+10`):** Barra flotante fija encima del pie para sumar o restar rápidamente sobre el campo numérico activo sin perder el foco.
- **➕ Añadir y ✏️ Editar productos:** Permite dar de alta productos no listados en Inventario y modificar cualquier producto existente en ambos modos antes de exportar.
- **🌗 Modo Claro / Oscuro manual:** Toggle en cabecera con persistencia y respeto automático a `prefers-color-scheme`.
- **❓ Ayuda y ✉️ Reporte de novedades:** Acceso rápido a la guía de uso, enlace directo a GitHub Issues y copia de productos `Sin asignar` o lugares modificados en la sesión.
- **📤 Exportación y Web Share API:** Genera el `.xlsx` final listo para compartir por WhatsApp, correo o guardar en el dispositivo:
  - **Inventario:** archivo `_COMPLETADO.xlsx` respetando la estructura original del libro.
  - **Pedido Conway:** archivo `_PEDIDO_CONWAY.xlsx` con la columna **`Resultado total (Pedido)`** y la columna adicional **`Pedido recomendado`** (entero redondeado hacia arriba con `Math.ceil` si es `> 0`, `0` si es `<= 0`, o celda vacía si falta el coeficiente o el stock).

---

## 📖 Guía rápida de uso

### 📦 Modo Inventario Mensual
1. Pulsa **Cargar Inventario Mensual (.xlsx)** y selecciona tu hoja mensual.
2. Usa el buscador y los filtros de **Familia**, **Lugar** y pestañas (**Todos / Pendientes / Contados**).
3. Abre cada ficha e introduce las cantidades en sus formatos (con la barra rápida `-10 / +10` si lo prefieres). Un producto solo pasa a **Contado (verde)** cuando todas sus casillas tienen número; si queda alguna vacía se marca como **Parcial (naranja)**.
4. Usa **➕ Añadir** o **✏️ Editar** para productos nuevos o correcciones, y pulsa el botón verde inferior para revisar celdas vacías y exportar el archivo `_COMPLETADO.xlsx`.

### 🚚 Modo Pedido Conway
1. Pulsa **Cargar Pedido Conway (.xlsx)** y selecciona el Excel con las filas `Ingrediente - ...` en la columna A y `Cantidad total` en la columna F (la app **ignora por completo la columna H**). El código entre paréntesis del ingrediente se cruza con `DEFAULT_COEFFICIENTS` en `catalog.js` y `Necesidad` se calcula redondeada a 2 decimales (`round2`).
2. **Avisos de coeficiente:** si algún ingrediente no tiene coeficiente asignado (o vale `0`), aparecerá un banner superior informativo y el botón naranja **`⚠️ Sin coeficiente`**. Pulsa sobre ese botón o en **✏️ Editar** para asignarlo.
3. Introduce el **Stock en almacén** para calcular el **Resultado total** (`Necesidad - Stock`, redondeado a 2 decimales) y ver el botón dinámico de estado en la cabecera de la tarjeta:
   - **Resultado > 0 (verde):** redondea siempre hacia arriba a la siguiente unidad entera (`Math.ceil`) y muestra **`Se recomienda pedir: X`**.
   - **Resultado < 0 (rojo):** el stock actual cubre la necesidad y muestra **`No se recomienda hacer pedido`**.
   - **Resultado = 0 o sin stock (neutro):** muestra **`Pedido: 0`** o **`Pendiente`**.
   - Además dispones de **`🧹 Limpiar`** para vaciar el stock y **`✏️ Editar`** para ajustar cualquier dato de la tarjeta.
4. Pulsa **💾 Exportar Excel Conway** en el pie para generar `_PEDIDO_CONWAY.xlsx`, que incluye tanto **Resultado total (Pedido)** como la columna adicional **Pedido recomendado** (entero redondeado hacia arriba si es `> 0`, `0` si es `<= 0`, o vacío si falta coeficiente o stock).

### ✉️ Contacto, fallos y mejoras
Desde el icono **✉️** de la cabecera puedes copiar automáticamente los productos `Sin asignar` o lugares editados en tu sesión y abrir una solicitud en **GitHub Issues**. Es muy sencillo: basta con **abrir el enlace**, **escribir un título**, **detallar lo que se solicita** (o pegar el resumen copiado) y **pulsar el botón verde de confirmar**.

---

## 📁 Estructura del proyecto

```text
GestInv/
├── index.html      # Interfaz móvil responsive, barra rápida y modales (#helpModal, #contactModal, etc.)
├── styles.css      # Estilos con soporte claro/oscuro y estados visuales
├── catalog.js      # Catálogo central: DEFAULT_LOCATIONS (198 entradas), DEFAULT_COEFFICIENTS (133 entradas) y utilidades de lugar
├── conway.js       # Lectura (ignorando col H), cálculo en tiempo real (round2/Math.ceil), tarjetas, edición y exportación Conway
├── app.js          # Lógica principal, pantalla de inicio, estado, inventario, filtros, tema y persistencia
├── manifest.json   # Metadatos para instalación como app nativa (PWA)
├── sw.js           # Service Worker (gestinv-cache-v6) para funcionamiento sin conexión
└── README.md       # Documentación del proyecto
```
