/**
 * Módulo de exportación a PDF para GestInv.
 * Utiliza jsPDF + jspdf-autotable (precacheados en sw.js para uso offline)
 * para generar informes limpios y listos para compartir o descargar en los tres modos:
 * Inventario Mensual, Pedido Conway y Pedido Diario.
 */

// ==========================================
// 1. UTILIDADES COMPARTIDAS DE GENERACIÓN PDF
// ==========================================

/**
 * Obtiene el constructor jsPDF cargado desde CDN y valida su disponibilidad.
 * @returns {Function} Constructor de jsPDF.
 */
function getJsPdfConstructor() {
  const ctor =
    (window.jspdf && window.jspdf.jsPDF) ||
    (typeof window.jsPDF === "function" ? window.jsPDF : null);
  if (!ctor) {
    throw new Error(
      "La librería jsPDF no está disponible. Comprueba tu conexión la primera vez para guardarla en caché offline.",
    );
  }
  return ctor;
}

/**
 * Devuelve la fecha y hora actuales formateadas para títulos, resúmenes y nombres de archivo.
 * @returns {{dateStr: string, timeStr: string, fileDate: string}}
 */
function getCurrentPdfTimestamp() {
  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, "0");
  const dd = String(now.getDate()).padStart(2, "0");
  const hh = String(now.getHours()).padStart(2, "0");
  const min = String(now.getMinutes()).padStart(2, "0");

  return {
    dateStr: `${dd}/${mm}/${yyyy}`,
    timeStr: `${hh}:${min}`,
    fileDate: `${yyyy}-${mm}-${dd}`,
  };
}

/**
 * Crea un documento jsPDF con cabecera homogénea, fecha y recuadro de resumen.
 * @param {Object} options Configuración de la cabecera.
 * @param {string} options.title Título principal del informe.
 * @param {string} [options.subtitle] Subtítulo opcional (ej. nombre del archivo origen).
 * @param {string[]} [options.summaryLines] Líneas informativas de resumen.
 * @param {"portrait"|"landscape"} [options.orientation="portrait"] Orientación de página.
 * @param {number[]} [options.accentColor=[37,99,235]] Color RGB de la franja superior.
 * @returns {{doc: Object, startY: number}} Instancia jsPDF y posición Y libre para la tabla.
 */
function createStyledPdfDocument({
  title,
  subtitle = "",
  summaryLines = [],
  orientation = "portrait",
  accentColor = [37, 99, 235],
}) {
  const JsPDF = getJsPdfConstructor();
  const doc = new JsPDF({
    orientation,
    unit: "mm",
    format: "a4",
  });

  if (typeof doc.autoTable !== "function") {
    throw new Error(
      "El complemento jspdf-autotable no está disponible. Recarga con conexión para cachearlo offline.",
    );
  }

  const pageWidth = doc.internal.pageSize.getWidth();
  const marginX = 12;
  const contentWidth = pageWidth - marginX * 2;
  const ts = getCurrentPdfTimestamp();

  // Franja superior de color institucional
  doc.setFillColor(accentColor[0], accentColor[1], accentColor[2]);
  doc.rect(0, 0, pageWidth, 4, "F");

  // Título y metadatos
  doc.setTextColor(15, 23, 42);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(16);
  doc.text(title, marginX, 14);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(9.5);
  doc.setTextColor(100, 116, 139);
  doc.text(`Generado: ${ts.dateStr} ${ts.timeStr}`, pageWidth - marginX, 14, {
    align: "right",
  });

  let cursorY = 20;
  if (subtitle) {
    doc.setFontSize(9.5);
    doc.setTextColor(71, 85, 105);
    const wrappedSub = doc.splitTextToSize(subtitle, contentWidth);
    doc.text(wrappedSub, marginX, cursorY);
    cursorY += wrappedSub.length * 4.5 + 2;
  }

  // Caja de resumen del conteo/pedido
  const cleanSummary = summaryLines.filter(Boolean);
  if (cleanSummary.length) {
    const lineHeight = 5;
    const boxPadding = 3.5;
    const wrappedLines = [];
    cleanSummary.forEach((line) => {
      doc.splitTextToSize(line, contentWidth - boxPadding * 2).forEach((l) => {
        wrappedLines.push(l);
      });
    });
    const boxHeight = wrappedLines.length * lineHeight + boxPadding * 2 - 1;

    doc.setFillColor(241, 245, 249);
    doc.setDrawColor(203, 213, 225);
    doc.roundedRect(marginX, cursorY, contentWidth, boxHeight, 2, 2, "FD");

    doc.setTextColor(30, 41, 59);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    wrappedLines.forEach((line, idx) => {
      doc.text(line, marginX + boxPadding, cursorY + boxPadding + 3.2 + idx * lineHeight);
    });

    cursorY += boxHeight + 5;
  } else {
    cursorY += 2;
  }

  return { doc, startY: cursorY };
}

/**
 * Añade pie de página con texto informativo y numeración "Página X de Y" a todas las hojas.
 * @param {Object} doc Instancia jsPDF ya renderizada.
 * @param {string} leftLabel Etiqueta mostrada a la izquierda del pie.
 */
function addPdfPageFooters(doc, leftLabel) {
  const totalPages = doc.internal.getNumberOfPages();
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();

  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setDrawColor(226, 232, 240);
    doc.line(12, pageHeight - 10, pageWidth - 12, pageHeight - 10);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(leftLabel, 12, pageHeight - 6);
    doc.text(`Página ${i} de ${totalPages}`, pageWidth - 12, pageHeight - 6, {
      align: "right",
    });
  }
}

/**
 * Comparte el PDF generado mediante Web Share API si el dispositivo lo admite
 * o ejecuta una descarga directa como respaldo en navegadores de escritorio.
 * @param {Object} doc Instancia jsPDF.
 * @param {string} outFileName Nombre del archivo .pdf de salida.
 * @returns {Promise<void>}
 */
async function shareOrDownloadPdf(doc, outFileName) {
  const safeFileName = sanitizeFileName(outFileName, "informe.pdf");
  const blob = doc.output("blob");
  const file = new File([blob], safeFileName, { type: "application/pdf" });

  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({
        files: [file],
        title: safeFileName,
      });
      return;
    } catch (err) {
      // Si el usuario cancela el diálogo nativo de compartir, no se fuerza descarga duplicada.
      if (err && err.name === "AbortError") return;
    }
  }

  doc.save(safeFileName);
}

/**
 * Muestra un aviso claro en caso de error al generar el PDF.
 * @param {Error} err Error capturado.
 */
function handlePdfExportError(err) {
  console.error("Error exportando PDF:", err);
  const message =
    err && err.message ? err.message : "No se pudo generar el archivo PDF.";
  alert(`Error al exportar PDF:\n${message}`);
}

// ==========================================
// 2. EXPORTACIÓN PDF: INVENTARIO MENSUAL
// ==========================================

/**
 * Genera y comparte/descarga el PDF del Inventario Mensual actual.
 * @param {boolean} [fillZeros=false] Si es true, sustituye las casillas vacías por 0 en el informe.
 * @returns {Promise<void>}
 */
async function exportInventoryPdf(fillZeros = false) {
  const products = getInventoryProducts();
  if (!products.length) {
    alert("No hay productos en el inventario para exportar.");
    return;
  }

  try {
    let counted = 0;
    let partial = 0;
    let untouched = 0;
    let emptyCells = 0;

    products.forEach((p) => {
      if (typeof normalizeProductLocationCounts === "function") {
        normalizeProductLocationCounts(p);
      }
      const st = getProductStatus(p);
      if (st === "completed") counted++;
      else if (st === "partial") partial++;
      else untouched++;

      if (typeof getProductProgressCounts === "function") {
        const progress = getProductProgressCounts(p);
        emptyCells += Math.max(0, progress.total - progress.filled);
      } else {
        (p.formats || []).forEach((f) => {
          if (f.value === null || f.value === undefined || isNaN(f.value)) {
            emptyCells++;
          }
        });
      }
    });

    const emptyNote = fillZeros
      ? `Casillas vacías rellenadas con 0: ${emptyCells}`
      : `Casillas vacías dejadas en blanco: ${emptyCells}`;

    const fileBase = state.fileName
      ? state.fileName.replace(/\.xlsx?$/i, "")
      : "inventario";
    const outFileName = sanitizeFileName(
      `${fileBase}_COMPLETADO.pdf`,
      "inventario_COMPLETADO.pdf",
    );

    const { doc, startY } = createStyledPdfDocument({
      title: "Inventario Mensual",
      subtitle: state.fileName ? `Archivo origen: ${state.fileName}` : "",
      summaryLines: [
        `Total productos: ${products.length}  |  Contados: ${counted}  |  Parciales: ${partial}  |  Sin contar: ${untouched}`,
        emptyNote,
      ],
      orientation: "landscape",
      accentColor: [37, 99, 235],
    });

    const bodyRows = products.map((p) => {
      const isMultiLoc =
        typeof isMultiLocationProduct === "function" && isMultiLocationProduct(p);
      const locs = isMultiLoc ? getProductLocations(p) : [];

      const formatsText = (p.formats || []).length
        ? p.formats
            .map((f, fIdx) => {
              const hasVal =
                f.value !== null && f.value !== undefined && !isNaN(f.value);
              const valText = hasVal
                ? formatSpanishDecimal(f.value)
                : fillZeros
                  ? "0"
                  : "—";
              if (!isMultiLoc) {
                return `${f.unit}: ${valText}`;
              }
              const detailParts = locs.map((loc) => {
                const rawLocVal = p.countsByLocation?.[loc]?.[fIdx];
                const locHasVal =
                  rawLocVal !== null &&
                  rawLocVal !== undefined &&
                  !isNaN(rawLocVal);
                return `${loc}: ${locHasVal ? formatSpanishDecimal(rawLocVal) : fillZeros ? "0" : "—"}`;
              });
              return `${f.unit}: ${valText} (${detailParts.join(" · ")})`;
            })
            .join("\n")
        : "—";

      return [
        p.code || "—",
        p.name || "—",
        p.family || "Sin familia",
        p.location || "Sin asignar",
        formatsText,
      ];
    });

    doc.autoTable({
      startY,
      head: [["Código", "Producto", "Familia", "Lugar", "Conteo / Formatos"]],
      body: bodyRows,
      margin: { left: 12, right: 12, bottom: 14 },
      styles: {
        fontSize: 8.5,
        cellPadding: 2.5,
        textColor: [15, 23, 42],
        lineColor: [226, 232, 240],
        lineWidth: 0.1,
        valign: "middle",
      },
      headStyles: {
        fillColor: [30, 41, 59],
        textColor: [255, 255, 255],
        fontStyle: "bold",
      },
      alternateRowStyles: {
        fillColor: [248, 250, 252],
      },
      columnStyles: {
        0: { cellWidth: 22, halign: "left" },
        1: { cellWidth: 74 },
        2: { cellWidth: 38 },
        3: { cellWidth: 42 },
        4: { cellWidth: "auto" },
      },
      didParseCell: (hookData) => {
        if (hookData.section === "body" && hookData.column.index === 3) {
          const val = String(hookData.cell.raw || "");
          if (val.toLowerCase() === "sin asignar") {
            hookData.cell.styles.textColor = [180, 83, 9];
            hookData.cell.styles.fontStyle = "bold";
          }
        }
      },
    });

    addPdfPageFooters(doc, `GestInv · Inventario Mensual · ${outFileName}`);
    await shareOrDownloadPdf(doc, outFileName);
    showToast(`✅ Exportado ${outFileName}`, 3500);
  } catch (err) {
    handlePdfExportError(err);
  }
}

// ==========================================
// 3. EXPORTACIÓN PDF: PEDIDO CONWAY
// ==========================================

/**
 * Genera y comparte/descarga el PDF resumen del Pedido Conway actual.
 * Incluye la columna "Pedido rec." con redondeo hacia arriba cuando el resultado es > 0.
 * Si fillZeros es true, sustituye stock vacío por 0 solo en el informe generado (sin alterar localStorage).
 * @param {boolean} [fillZeros=false] Si es true, aplica stock = 0 en artículos sin stock introducido.
 * @returns {Promise<void>}
 */
async function exportConwayPdf(fillZeros = false) {
  const items = getConwayItems();
  if (!items.length) {
    alert("No hay artículos en el Pedido Conway para exportar.");
    return;
  }

  try {
    let calculated = 0;
    let pending = 0;
    let missingCoef = 0;
    let emptyStockCount = 0;
    let toOrderCount = 0;

    const bodyRows = items.map((item) => {
      const rawHasStock =
        item.stockAlmacen !== null &&
        item.stockAlmacen !== undefined &&
        !isNaN(item.stockAlmacen);
      if (!rawHasStock) emptyStockCount++;

      const effectiveItem =
        !rawHasStock && fillZeros ? { ...item, stockAlmacen: 0 } : item;
      const calc = computeConwayItem(effectiveItem);

      if (!calc.hasValidCoef) missingCoef++;
      if (calc.hasValidCoef && calc.hasStock) calculated++;
      else pending++;

      let pedidoRec = "—";
      if (calc.hasValidCoef && calc.hasStock && calc.resultadoTotal !== null) {
        const recNum =
          calc.resultadoTotal > 0 ? Math.ceil(calc.resultadoTotal) : 0;
        if (recNum > 0) toOrderCount++;
        pedidoRec = String(recNum);
      }

      const stockDisplay = rawHasStock
        ? formatConwayNumber(item.stockAlmacen)
        : fillZeros
          ? "0"
          : "—";

      return [
        item.ingredient || "—",
        formatConwayNumber(item.cantidadTotal),
        calc.hasValidCoef ? formatConwayNumber(item.coeficiente) : "Sin coef.",
        calc.hasValidCoef ? formatConwayNumber(calc.necesidad) : "—",
        stockDisplay,
        calc.resultadoTotal !== null
          ? formatConwayNumber(calc.resultadoTotal)
          : "—",
        pedidoRec,
      ];
    });

    const baseName = state.fileName
      ? state.fileName.replace(/\.xlsx?$/i, "")
      : "conway";
    const outFileName = sanitizeFileName(
      `${baseName}_PEDIDO_CONWAY.pdf`,
      "conway_PEDIDO_CONWAY.pdf",
    );
    const stockNote = fillZeros
      ? `Stocks vacíos rellenados con 0: ${emptyStockCount}`
      : `Stocks vacíos dejados en blanco: ${emptyStockCount}`;

    const { doc, startY } = createStyledPdfDocument({
      title: "Pedido Conway",
      subtitle: state.fileName ? `Archivo origen: ${state.fileName}` : "",
      summaryLines: [
        `Total ingredientes: ${items.length}  |  Calculados: ${calculated}  |  Pendientes: ${pending}  |  Sin coeficiente: ${missingCoef}`,
        `Artículos con pedido recomendado (> 0): ${toOrderCount}  |  ${stockNote}`,
      ],
      orientation: "landscape",
      accentColor: [217, 119, 6],
    });

    doc.autoTable({
      startY,
      head: [
        [
          "Ingrediente",
          "Cant. total",
          "Coef.",
          "Necesidad",
          "Stock",
          "Resultado",
          "Pedido rec.",
        ],
      ],
      body: bodyRows,
      margin: { left: 12, right: 12, bottom: 14 },
      styles: {
        fontSize: 8.5,
        cellPadding: 2.5,
        textColor: [15, 23, 42],
        lineColor: [226, 232, 240],
        lineWidth: 0.1,
        valign: "middle",
      },
      headStyles: {
        fillColor: [30, 41, 59],
        textColor: [255, 255, 255],
        fontStyle: "bold",
      },
      alternateRowStyles: {
        fillColor: [248, 250, 252],
      },
      columnStyles: {
        0: { cellWidth: "auto" },
        1: { cellWidth: 24, halign: "right" },
        2: { cellWidth: 22, halign: "right" },
        3: { cellWidth: 24, halign: "right" },
        4: { cellWidth: 22, halign: "right" },
        5: { cellWidth: 24, halign: "right" },
        6: { cellWidth: 26, halign: "center", fontStyle: "bold" },
      },
      didParseCell: (hookData) => {
        if (hookData.section !== "body") return;
        const rowRaw = hookData.row.raw;
        if (rowRaw && rowRaw[2] === "Sin coef.") {
          hookData.cell.styles.fillColor = [254, 243, 199];
          if (hookData.column.index === 2) {
            hookData.cell.styles.textColor = [180, 83, 9];
            hookData.cell.styles.fontStyle = "bold";
          }
          return;
        }
        if (hookData.column.index === 6) {
          const recVal = Number(hookData.cell.raw);
          if (!isNaN(recVal) && recVal > 0) {
            hookData.cell.styles.fillColor = [220, 252, 231];
            hookData.cell.styles.textColor = [21, 128, 61];
          } else if (hookData.cell.raw === "0") {
            hookData.cell.styles.textColor = [185, 28, 28];
          }
        }
      },
    });

    addPdfPageFooters(doc, `GestInv · Pedido Conway · ${outFileName}`);
    await shareOrDownloadPdf(doc, outFileName);
    showToast(`✅ Exportado ${outFileName}`, 3500);
  } catch (err) {
    handlePdfExportError(err);
  }
}

// ==========================================
// 4. EXPORTACIÓN PDF: PEDIDO DIARIO
// ==========================================

/**
 * Genera y comparte/descarga el PDF del Pedido Diario reutilizando buildDailyExportData().
 * @param {boolean} [fillZeros=false] Si es true, rellena campos vacíos con 0 en la tabla exportada.
 * @returns {Promise<void>}
 */
async function exportDailyPdf(fillZeros = false) {
  const data = buildDailyExportData(fillZeros);
  if (!data.items.length) {
    alert("No hay artículos en el Conteo Diario para exportar.");
    return;
  }

  try {
    let counted = 0;
    let partial = 0;
    let pending = 0;
    let emptyCells = 0;
    let totalCajas = 0;
    let totalUnidades = 0;

    data.items.forEach((item) => {
      const st = getDailyItemStatus(item);
      if (st === "done") counted++;
      else if (st === "partial") partial++;
      else pending++;

      if (item.cajas === null || item.cajas === undefined) emptyCells++;
      else totalCajas += item.cajas;

      if (item.unidades === null || item.unidades === undefined) emptyCells++;
      else totalUnidades += item.unidades;
    });

    const outFileName = sanitizeFileName(
      `${data.fileNameBase}.pdf`,
      "CONTEO_DIARIO.pdf",
    );
    const emptyNote = fillZeros
      ? `Campos vacíos rellenados con 0: ${emptyCells}`
      : `Campos vacíos dejados en blanco: ${emptyCells}`;

    const { doc, startY } = createStyledPdfDocument({
      title: data.title,
      subtitle: "Conteo rápido diario (Cajas y Unidades)",
      summaryLines: [
        `Total artículos: ${data.items.length}  |  Contados: ${counted}  |  Parciales: ${partial}  |  Sin contar: ${pending}`,
        `Total Cajas: ${totalCajas}  |  Total Unidades: ${totalUnidades}  |  ${emptyNote}`,
      ],
      orientation: "portrait",
      accentColor: [22, 163, 74],
    });

    const bodyRows = data.rows.map((row) => [
      row[0],
      row[1],
      row[2] === "" ? "—" : String(row[2]),
      row[3] === "" ? "—" : String(row[3]),
    ]);

    doc.autoTable({
      startY,
      head: [data.headers],
      body: bodyRows,
      margin: { left: 12, right: 12, bottom: 14 },
      styles: {
        fontSize: 9.5,
        cellPadding: 3,
        textColor: [15, 23, 42],
        lineColor: [226, 232, 240],
        lineWidth: 0.1,
        valign: "middle",
      },
      headStyles: {
        fillColor: [30, 41, 59],
        textColor: [255, 255, 255],
        fontStyle: "bold",
      },
      alternateRowStyles: {
        fillColor: [248, 250, 252],
      },
      columnStyles: {
        0: { cellWidth: 42 },
        1: { cellWidth: "auto" },
        2: { cellWidth: 24, halign: "center", fontStyle: "bold" },
        3: { cellWidth: 24, halign: "center", fontStyle: "bold" },
      },
    });

    addPdfPageFooters(doc, `GestInv · Conteo Diario · ${outFileName}`);
    await shareOrDownloadPdf(doc, outFileName);
    showToast(`✅ Exportado ${outFileName}`, 3500);
  } catch (err) {
    handlePdfExportError(err);
  }
}
