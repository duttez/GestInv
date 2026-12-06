# 📦 Control de Inventario Local (PWA)

Aplicación web progresiva (**PWA**) diseñada para realizar el conteo de inventario mensual de un restaurante directamente desde el teléfono móvil (**Android**, **iOS** o navegador web) **100 % en local y sin necesidad de conexión a internet**.

Lee la plantilla oficial en formato Excel (`.xlsx`), adapta dinámicamente los campos de entrada según los formatos de empaquetado de cada producto (`Unidad`, `Kilogramo`, `Litro`, `Caja`, `Box`, `Bolsa`, `Barril`, etc.) y exporta una copia idéntica con los datos rellenados lista para compartir.

---

## ✨ Características principales

- **🔒 100 % Local y Offline:** Todos los datos se procesan en el navegador del dispositivo mediante [SheetJS](https://sheetjs.com/) y se guardan automáticamente en `localStorage`. Funciona dentro de cámaras frigoríficas o almacenes sin cobertura.
- **📊 Lectura dinámica de Excel (`.xlsx`):** Detecta automáticamente todos los artículos, sus familias y las parejas de columnas `Cantidad` + `Unidad` activas en cada fila, soportando cambios de catálogo o de número de columnas de un mes a otro.
- **🔍 Búsqueda y filtrado rápido:**
  - Buscador instantáneo por **nombre** o **código de artículo**.
  - Filtro desplegable por **Familia** (`Bebidas`, `Pollo`, `Salsas`, `P&P`, `Helados/Postres`, etc.).
  - Pestañas de estado: **Todos**, **Pendientes** y **Contados**.
- **🔢 Soporte para enteros y decimales:** Teclado numérico adaptado para contar tanto unidades/cajas enteras como productos a granel (`Kg` / `Litro`).
- **✅ Comprobación antes de exportar:** Al finalizar, analiza el inventario y avisa si quedan productos sin tocar o formatos secundarios en blanco, permitiendo:
  1. Revisar directamente los productos pendientes.
  2. Rellenar automáticamente los huecos con `0` y exportar.
  3. Exportar dejando las celdas vacías en blanco.
- **📤 Compartir directo en móvil:** Integración con la _Web Share API_ para enviar el Excel generado directamente por WhatsApp, correo o guardarlo en el dispositivo.

---

## 📁 Estructura del proyecto

```text
GestInv/
├── index.html      # Interfaz móvil responsive, estilos y modal de validación
├── app.js          # Lógica de lectura/escritura .xlsx, filtros y persistencia local
├── manifest.json   # Metadatos para instalación como app nativa (PWA)
├── sw.js           # Service Worker para almacenamiento en caché y uso sin conexión
└── README.md       # Documentación del proyecto
```
