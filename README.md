# 📦 GestInv · Control de Inventario y Pedido Conway (PWA)

Aplicación web progresiva (**PWA**) diseñada para realizar el conteo de inventario mensual y el cálculo de pedidos Conway de un restaurante directamente desde el teléfono móvil (**Android**, **iOS** o navegador web) **100 % en local y sin necesidad de conexión a internet**.

---

## ✨ Características principales

- **🔒 100 % Local y Offline:** Todos los datos se procesan en el navegador del dispositivo mediante [SheetJS](https://sheetjs.com/) y se guardan automáticamente en `localStorage`. Funciona dentro de cámaras frigoríficas o almacenes sin cobertura.
- **🏠 Pantalla de inicio con selector de modo:**
  - **📦 Inventario Mensual (`.xlsx`):** Lectura dinámica de artículos, familias, ubicaciones y parejas de columnas `Cantidad` + `Unidad`.
  - **🚚 Pedido Conway (`.xlsx`):** Lectura de filas `Ingrediente - ...`, cálculo de `Necesidad = Cantidad total / Coeficiente`, detección de artículos sin coeficiente (`⚠️ Sin coeficiente`) y cálculo de `Resultado total = Necesidad - Stock en almacén` con recomendación automática (`Se recomienda pedir: X` redondeando hacia arriba con `Math.ceil` si `> 0`, `No se recomienda hacer pedido` si `< 0`, y estado neutro si es `0` o falta el stock).
- **✅ Estados reales en Inventario:**
  - **Contados (verde):** Solo cuando **todas** las casillas de formato del producto tienen un valor numérico válido.
  - **Parciales (naranja):** Tienen al menos 1 casilla rellena pero les falta alguna; siguen apareciendo en la pestaña **Pendientes**.
  - **Pendientes (neutro):** Sin ninguna casilla rellena.
- **📍 Ubicaciones predefinidas y filtro por Lugar:**
  - Diccionario integrado `DEFAULT_LOCATIONS` con 198 códigos mapeados.
  - Los artículos nuevos sin localización aparecen como **`Sin asignar`** con distintivo visual.
  - Filtro individual por zona (`Apex`, `Barra`, `Cocina`, `Congelador`, `Delivery`, `Nevera`, `Oficina`, `Secos`, `Sótano`, `Sin asignar`) que detecta ubicaciones múltiples separadas por `" / "`.
- **⚡ Barra rápida (`-10`, `-5`, `-1`, `+1`, `+5`, `+10`):** Barra flotante fija encima del pie para sumar o restar rápidamente sobre el campo numérico activo sin perder el foco.
- **➕ Añadir y ✏️ Editar productos:** Permite dar de alta productos no listados en Inventario y modificar cualquier producto existente en ambos modos antes de exportar.
- **🌗 Modo Claro / Oscuro manual:** Toggle en cabecera con persistencia y respeto automático a `prefers-color-scheme`.
- **❓ Ayuda y ✉️ Reporte de novedades:** Acceso rápido a la guía de uso, enlace directo a GitHub Issues y copia de productos `Sin asignar` o lugares modificados en la sesión.
- **📤 Exportación y Web Share API:** Genera el `.xlsx` final (tanto para Inventario como para Pedido Conway) listo para compartir por WhatsApp, correo o guardar en el dispositivo.

---

## 📖 Guía rápida de uso

### 📦 Modo Inventario Mensual
1. Pulsa **Cargar Inventario Mensual (.xlsx)** y selecciona tu hoja mensual.
2. Usa el buscador y los filtros de **Familia**, **Lugar** y pestañas (**Todos / Pendientes / Contados**).
3. Abre cada ficha e introduce las cantidades en sus formatos (con la barra rápida `-10 / +10` si lo prefieres). Un producto solo pasa a **Contado (verde)** cuando todas sus casillas tienen número; si queda alguna vacía se marca como **Parcial (naranja)**.
4. Usa **➕ Añadir** o **✏️ Editar** para productos nuevos o correcciones, y pulsa el botón verde inferior para revisar celdas vacías y exportar el archivo `_COMPLETADO.xlsx`.

### 🚚 Modo Pedido Conway
1. Pulsa **Cargar Pedido Conway (.xlsx)** y selecciona el Excel con las filas `Ingrediente - ...` en la columna A.
2. **Avisos de coeficiente:** si algún ingrediente no tiene coeficiente asignado (o vale `0`), aparecerá un banner superior y el indicador naranja **`⚠️ Sin coeficiente`**. Pulsa sobre ese botón o en **✏️ Editar** para asignarlo.
3. Introduce el **Stock en almacén** para obtener el **Resultado total** (`Necesidad - Stock`) y la recomendación:
   - **Resultado > 0 (verde):** se redondea siempre hacia arriba a la siguiente unidad entera (`Math.ceil`) y muestra **`Se recomienda pedir: X`**.
   - **Resultado < 0 (rojo):** el stock actual cubre la necesidad y muestra **`No se recomienda hacer pedido`**.
   - **Resultado = 0 o sin stock (neutro):** muestra **`Pedido: 0`** o **`Pendiente`**.
4. Pulsa **💾 Exportar Excel Conway** en el pie para generar `_PEDIDO_CONWAY.xlsx`.

### ✉️ Contacto, fallos y mejoras
Desde el icono **✉️** de la cabecera puedes copiar automáticamente los productos `Sin asignar` o lugares editados en tu sesión y abrir una incidencia en **GitHub Issues**. Una vez se abra la página de GitHub, únicamente hay que **poner un título**, **escribir lo que se solicita** y **pulsar en el botón verde de confirmar**.

---

## 📁 Estructura del proyecto

```text
GestInv/
├── index.html      # Interfaz móvil responsive, barra rápida y modales
├── styles.css      # Estilos con soporte claro/oscuro y estados visuales
├── catalog.js      # Diccionarios DEFAULT_LOCATIONS y DEFAULT_COEFFICIENTS y utilidades de lugar
├── conway.js       # Lectura, cálculo en tiempo real, edición y exportación de Pedido Conway
├── app.js          # Lógica principal, estado, inventario, filtros, tema y persistencia
├── manifest.json   # Metadatos para instalación como app nativa (PWA)
├── sw.js           # Service Worker (gestinv-cache-v4) para uso sin conexión
└── README.md       # Documentación del proyecto
```
