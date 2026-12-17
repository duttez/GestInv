# 📦 GestInv · Control de Inventario y Pedido Conway (PWA)

Aplicación web progresiva (**PWA**) diseñada para realizar el conteo de inventario mensual y el cálculo de pedidos Conway de un restaurante directamente desde el teléfono móvil (**Android**, **iOS** o navegador web) **100 % en local y sin necesidad de conexión a internet**.

---

## ✨ Características principales

- **🔒 100 % Local y Offline:** Todos los datos se procesan en el navegador del dispositivo mediante [SheetJS](https://sheetjs.com/) y se guardan automáticamente en `localStorage`. Funciona dentro de cámaras frigoríficas o almacenes sin cobertura.
- **🏠 Pantalla de inicio con selector de modo:**
  - **📦 Inventario Mensual (`.xlsx`):** Lectura dinámica de artículos, familias, ubicaciones y parejas de columnas `Cantidad` + `Unidad`.
  - **🚚 Pedido Conway (`.xlsx`):** Lectura de filas `Ingrediente - ...`, cálculo de `Necesidad = Cantidad total / Coeficiente` y `Resultado total = Necesidad - Stock en almacén` sin redondeos (permitiendo negativos, con código visual verde/rojo).
- **✅ Estados reales en Inventario:**
  - **Contados (verde):** Solo cuando **todas** las casillas de formato del producto tienen un valor numérico válido.
  - **Parciales (naranja):** Tienen al menos 1 casilla rellena pero les falta alguna; siguen apareciendo en la pestaña **Pendientes**.
  - **Pendientes (neutro):** Sin ninguna casilla rellena.
- **📍 Ubicaciones predefinidas y filtro por Lugar:**
  - Diccionario integrado `DEFAULT_LOCATIONS` con 195 códigos mapeados.
  - Los artículos nuevos sin localización aparecen como **`Sin asignar`** con distintivo visual.
  - Filtro individual por zona (`Apex`, `Barra`, `Cocina`, `Congelador`, `Delivery`, `Nevera`, `Oficina`, `Secos`, `Sótano`, `Sin asignar`) que detecta ubicaciones múltiples separadas por `" / "`.
- **⚡ Barra rápida (`-10`, `-5`, `-1`, `+1`, `+5`, `+10`):** Barra flotante fija encima del pie para sumar o restar rápidamente sobre el campo numérico activo sin perder el foco.
- **➕ Añadir y ✏️ Editar productos:** Permite dar de alta productos no listados en Inventario y modificar cualquier producto existente en ambos modos antes de exportar.
- **🌗 Modo Claro / Oscuro manual:** Toggle en cabecera con persistencia y respeto automático a `prefers-color-scheme`.
- **❓ Ayuda y ✉️ Reporte de novedades:** Acceso rápido a la guía de uso, enlace directo a GitHub Issues y copia de productos `Sin asignar` o lugares modificados en la sesión.
- **📤 Exportación y Web Share API:** Genera el `.xlsx` final (tanto para Inventario como para Pedido Conway) listo para compartir por WhatsApp, correo o guardar en el dispositivo.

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
├── sw.js           # Service Worker (gestinv-cache-v3) para uso sin conexión
└── README.md       # Documentación del proyecto
```
