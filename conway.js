/**
 * Módulo de Pedido Conway (.xlsx).
 * Gestiona la lectura del libro Excel de previsión Conway, el cruce de códigos con
 * el catálogo maestro (catalog.js / catalog.json), el cálculo en tiempo real frente al stock de almacén,
 * el renderizado de tarjetas interactivas, la edición puntual y la exportación final.
 */

/**
 * Convierte un valor leído de Excel o de un input HTML a número válido.
 * Acepta tanto punto como coma decimal (formato habitual en español).
 * @param {*} val Valor crudo de celda o formulario.
 * @returns {number|null} Número parseado o null si está vacío o no es numérico.
 */
function parseExcelNumber(val) {
  return parseSpanishDecimal(val);
}

/**
 * Redondea un número a 2 decimales evitando imprecisiones binarias de coma flotante.
 * Se suma Number.EPSILON antes de multiplicar para que valores frontera (ej. 1.005)
 * no queden ligeramente por debajo en IEEE-754 y redondeen correctamente hacia arriba.
 * @param {number} num Valor numérico a redondear.
 * @returns {number} Valor redondeado a 2 decimales.
 */
function round2(num) {
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

/**
 * Elimina ruido residual de coma flotante (ej. 0.30000000000000004) al mostrar cifras.
 * @param {number|null} num Número a limpiar.
 * @returns {number|null} Número con precisión limpia o null si no es válido.
 */
function cleanFloat(num) {
  if (num === null || num === undefined || isNaN(num)) return null;
  return parseFloat(Number(num).toPrecision(12));
}

/**
 * Formatea un número para su visualización en tarjetas Conway.
 * @param {number|null} num Valor numérico.
 * @returns {string} Representación textual limpia o "—" si no existe valor.
 */
function formatConwayNumber(num) {
  if (num === null || num === undefined || isNaN(num)) return "—";
  return formatSpanishDecimal(cleanFloat(num));
}

/**
 * Lee un libro Excel de Pedido Conway, extrae los ingredientes y carga el estado inicial.
 * - Solo procesa filas cuya columna A empiece por "Ingrediente -".
 * - Lee "Cantidad total" de la columna F (índice 5) e ignora por completo la columna H,
 *   ya que el cálculo de necesidad propio a partir del coeficiente es más fiable y uniforme
 *   que la cifra precalculada en la hoja origen.
 * - Extrae el código entre paréntesis al final del ingrediente para buscar su coeficiente mediante getDefaultCoefficient().
 * @param {ArrayBuffer} arrayBuffer Contenido binario del archivo .xlsx.
 * @param {string} fileName Nombre del archivo seleccionado.
 * @returns {boolean} true si se cargaron artículos válidos; false en caso contrario.
 */
function parseConwayWorkbook(arrayBuffer, fileName) {
  let workbook;
  try {
    workbook = XLSX.read(arrayBuffer, { type: "array", sheetRows: 5001 });
  } catch (err) {
    console.warn("Error leyendo Excel de Conway:", err);
    alert(
      "No se pudo leer el archivo Excel de Pedido Conway. Comprueba que no esté corrupto o protegido con contraseña y que sea un .xlsx o .xls válido.",
    );
    return false;
  }

  const firstSheetName = workbook.SheetNames && workbook.SheetNames[0];
  const worksheet = firstSheetName ? workbook.Sheets[firstSheetName] : null;
  if (!worksheet) {
    alert("El archivo Excel de Pedido Conway no contiene ninguna hoja válida.");
    return false;
  }

  const rows = XLSX.utils.sheet_to_json(worksheet, {
    header: 1,
    defval: null,
  });

  if (!rows.length) {
    alert(
      "El archivo Excel de Pedido Conway parece estar vacío.\n\n" +
        "Para obtenerlo:\n" +
        "1. Accede a https://burgerking.storesace.com/ e inicia sesión con el usuario y la contraseña de la empresa.\n" +
        "2. En el menú de la izquierda, ve a Informes / Ventas / Artículos / Consumo Teórico.\n" +
        "3. Filtra por el rango de fechas.\n" +
        "4. Pulsa Exportar / Excel.",
    );
    return false;
  }

  const parsedItems = [];
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    if (!row || row[0] === null || row[0] === undefined) continue;

    const colA = String(row[0]).trim();
    if (!/^ingrediente\s*-/i.test(colA)) continue;

    const ingredient = colA.replace(/^ingrediente\s*-\s*/i, "").trim() || colA;
    // Columna F (índice 5): Cantidad total; la columna H se ignora intencionadamente.
    const cantidadTotal = parseExcelNumber(row[5]);

    // El código del artículo viene entre paréntesis al final del nombre (ej. "... (0103)").
    const codeMatch = ingredient.match(/\(([^)]+)\)\s*$/);
    const code = codeMatch ? codeMatch[1].trim() : "";

    let coeficiente = 0;
    if (code && typeof getDefaultCoefficient === "function") {
      const dictVal = getDefaultCoefficient(code);
      if (dictVal !== null && Number.isFinite(dictVal) && dictVal > 0) {
        coeficiente = dictVal;
      }
    }
    // Coeficiente 0 o ausente evita divisiones inválidas y activa el aviso visual al usuario.
    const missingCoefficient = coeficiente === 0;

    parsedItems.push({
      id: `conway_${r}`,
      rowIndex: r,
      code,
      rawIngredient: colA,
      ingredient,
      cantidadTotal: cantidadTotal !== null ? Math.max(0, cantidadTotal) : 0,
      coeficiente,
      missingCoefficient,
      stockAlmacen: null,
    });
  }

  if (!parsedItems.length) {
    alert(
      'No se encontraron filas válidas que comiencen por "Ingrediente - ..." en la columna A.\n\n' +
        "Recuerda exportar el Excel desde:\n" +
        "1. https://burgerking.storesace.com/ (usuario y contraseña de la empresa).\n" +
        "2. Menú de la izquierda: Informes / Ventas / Artículos / Consumo Teórico.\n" +
        "3. Filtra por el rango de fechas.\n" +
        "4. Pulsa Exportar / Excel.",
    );
    return false;
  }

  if (
    typeof isFirebaseSyncActive === "function" &&
    isFirebaseSyncActive() &&
    ((typeof isCloudUploadLocked === "function" && isCloudUploadLocked("conway")) ||
      (state.mode === "conway" && state.active === true))
  ) {
    if (typeof showToast === "function") {
      showToast(
        "Ya hay una sesión activa en la nube. Debes finalizarla antes de subir un nuevo Excel.",
        5000,
      );
    }
    return false;
  }

  const sessionId =
    typeof generateSyncSessionId === "function"
      ? generateSyncSessionId("conway")
      : typeof generateUniqueId === "function"
        ? generateUniqueId("conway")
        : `conway_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;

  state = {
    ...state,
    mode: "conway",
    active: true,
    sessionId,
    fileName,
    workbookBase64: "",
    sheetName: firstSheetName,
    products: [],
    conwayItems: parsedItems,
    statusFilter: "all",
    openProductId: null,
    locationChanges: [],
  };

  saveToStorage({ fullOverwrite: true });
  initUI();
  return true;
}

/**
 * Calcula en tiempo real la necesidad, el resultado total y la clase visual de un artículo Conway.
 * Tanto "necesidad" como "resultadoTotal" se redondean a 2 decimales con round2.
 * @param {Object} item Elemento de state.conwayItems.
 * @returns {{hasValidCoef: boolean, necesidad: number|null, hasStock: boolean, resultadoTotal: number|null, statusClass: string}}
 */
function computeConwayItem(item) {
  const rawCantidad = Number(item.cantidadTotal);
  const rawCoef = Number(item.coeficiente);
  const cantidad = Number.isFinite(rawCantidad) ? Math.max(0, rawCantidad) : 0;
  const coef = Number.isFinite(rawCoef) ? Math.max(0, rawCoef) : 0;
  const rawNecesidad = coef > 0 ? cantidad / coef : NaN;
  const roundedNecesidad = Number.isFinite(rawNecesidad)
    ? round2(rawNecesidad)
    : NaN;
  const hasValidCoef = coef > 0 && Number.isFinite(roundedNecesidad);
  const necesidad = hasValidCoef ? roundedNecesidad : null;

  const hasStock =
    item.stockAlmacen !== null &&
    item.stockAlmacen !== undefined &&
    item.stockAlmacen !== "" &&
    Number.isFinite(Number(item.stockAlmacen));

  let resultadoTotal = null;
  if (necesidad !== null && hasStock) {
    const rawResult = round2(
      necesidad - Math.max(0, Number(item.stockAlmacen)),
    );
    resultadoTotal = Number.isFinite(rawResult) ? rawResult : null;
  }

  let statusClass = "conway-neutral";
  if (resultadoTotal !== null) {
    if (resultadoTotal < 0) statusClass = "conway-negative";
    else if (resultadoTotal > 0) statusClass = "conway-positive";
  }

  return {
    hasValidCoef,
    necesidad,
    hasStock,
    resultadoTotal,
    statusClass,
  };
}

/**
 * Obtiene el texto y las clases CSS del botón dinámico de estado en la cabecera de la tarjeta.
 * Cuando el resultado es > 0 se redondea siempre hacia arriba con Math.ceil porque los pedidos
 * a proveedor se realizan en unidades/cajas enteras y redondear a la baja dejaría falta de género.
 * @param {Object} calc Resultado devuelto por computeConwayItem().
 * @returns {{text: string, cls: string}} Etiqueta y clases del botón de estado.
 */
function getConwayStatusBadge(calc) {
  if (!calc.hasValidCoef) {
    return {
      text: "⚠️ Sin coeficiente",
      cls: "badge partial conway-status-btn",
    };
  }
  if (calc.resultadoTotal === null) {
    return {
      text: "Pendiente",
      cls: "badge conway-status-btn",
    };
  }
  if (calc.resultadoTotal < 0) {
    return {
      text: "No se recomienda hacer pedido",
      cls: "badge danger conway-status-btn",
    };
  }
  if (calc.resultadoTotal > 0) {
    const recommendedUnits = Math.ceil(calc.resultadoTotal);
    return {
      text: `Se recomienda pedir: ${recommendedUnits}`,
      cls: "badge ok conway-status-btn",
    };
  }
  return {
    text: `Pedido: ${formatConwayNumber(calc.resultadoTotal)}`,
    cls: "badge conway-status-btn",
  };
}

/**
 * Gestiona el clic sobre el botón de estado de la cabecera Conway:
 * si falta el coeficiente abre el modal de edición; si ya está configurado enfoca el campo de stock.
 * @param {string} itemId Identificador del artículo Conway.
 */
function handleConwayStatusClick(itemId) {
  const item = state.conwayItems.find((i) => i.id === itemId);
  if (!item) return;
  const calc = computeConwayItem(item);
  if (!calc.hasValidCoef) {
    openConwayEditModal(itemId);
    return;
  }
  const input = document.getElementById(`conway_input_${itemId}`);
  if (input) {
    input.focus();
    input.select();
  }
}

/**
 * Determina si un artículo Conway está completo ("done") o pendiente ("pending") para las pestañas.
 * @param {Object} item Elemento de state.conwayItems.
 * @returns {"done"|"pending"} Estado de progreso del artículo.
 */
function getConwayItemStatus(item) {
  const calc = computeConwayItem(item);
  return calc.hasStock && calc.hasValidCoef ? "done" : "pending";
}

/**
 * Actualiza los contadores de las pestañas Todos / Pendientes / Calculados en modo Conway.
 */
function updateConwayCounters() {
  let pending = 0;
  let done = 0;
  state.conwayItems.forEach((item) => {
    if (getConwayItemStatus(item) === "done") done++;
    else pending++;
  });
  document.getElementById("countAll").textContent = state.conwayItems.length;
  document.getElementById("countPending").textContent = pending;
  document.getElementById("countDone").textContent = done;
}

let conwayToastTimer = null;

/**
 * Obtiene la lista de artículos Conway que no tienen coeficiente válido asignado.
 * @returns {Array<Object>} Artículos con missingCoefficient === true o coeficiente === 0.
 */
function getConwayMissingCoefficientItems() {
  if (!state || !Array.isArray(state.conwayItems)) return [];
  return state.conwayItems.filter(
    (item) =>
      item.missingCoefficient === true ||
      Number(item.coeficiente) === 0 ||
      !computeConwayItem(item).hasValidCoef,
  );
}

/**
 * Formatea un artículo Conway mostrando el nombre del ingrediente y su código entre paréntesis.
 * Evita duplicar el código si el nombre ya termina con "(código)".
 * @param {Object} item Elemento de state.conwayItems.
 * @returns {string} Etiqueta legible del ingrediente con su código entre paréntesis.
 */
function formatConwayMissingItemLabel(item) {
  const name = String(item.ingredient || "").trim();
  const code = String(item.code || "").trim();
  if (code) {
    const suffix = `(${code})`;
    return name.endsWith(suffix) ? name : `${name} ${suffix}`;
  }
  return /\([^)]+\)\s*$/.test(name) ? name : `${name} (S/C)`;
}

/**
 * Genera el resumen textual de artículos sin coeficiente para pegarlo en GitHub Issues.
 * @returns {string} Lista formateada o cadena vacía si no faltan coeficientes.
 */
function buildConwayMissingSummary() {
  const missingItems = getConwayMissingCoefficientItems();
  if (!missingItems.length) return "";

  const lines = ["Productos sin coeficiente asignado:"];
  missingItems.forEach((item) => {
    lines.push(`- ${formatConwayMissingItemLabel(item)}`);
  });
  return lines.join("\n");
}

/**
 * Copia un texto al portapapeles usando Clipboard API con respaldo mediante textarea temporal.
 * @param {string} text Texto a copiar.
 * @returns {Promise<boolean>} true si se pudo copiar.
 */
async function copyTextToClipboard(text) {
  if (!text) return false;

  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (err) {
      // Continúa con el respaldo clásico si el navegador restringe Clipboard API.
    }
  }

  const tempTextarea = document.createElement("textarea");
  tempTextarea.value = text;
  tempTextarea.setAttribute("readonly", "");
  tempTextarea.style.position = "fixed";
  tempTextarea.style.top = "-9999px";
  tempTextarea.style.left = "-9999px";
  document.body.appendChild(tempTextarea);
  tempTextarea.focus();
  tempTextarea.select();
  tempTextarea.setSelectionRange(0, tempTextarea.value.length);

  let copied;
  try {
    copied = document.execCommand("copy");
  } catch (err) {
    copied = false;
  }
  document.body.removeChild(tempTextarea);
  return copied;
}

/**
 * Muestra confirmación visual en el banner y mediante aviso flotante tras copiar los artículos sin coeficiente.
 * @param {number} count Número de productos sin coeficiente copiados.
 * @param {boolean} copiedOk Indica si el copiado al portapapeles tuvo éxito.
 */
function showConwayCopyConfirmation(count, copiedOk) {
  const unitLabel = count === 1 ? "producto" : "productos";
  const message = copiedOk
    ? `✅ Copiados ${count} ${unitLabel} sin coeficiente al portapapeles para pegarlos en la solicitud de cambios en GitHub.`
    : `⚠️ No se pudo copiar automáticamente. Usa el botón ✉️ para copiar los ${count} ${unitLabel} manualmente.`;

  const bannerFeedback = document.getElementById("conwayBannerFeedback");
  if (bannerFeedback) {
    bannerFeedback.textContent = message;
    bannerFeedback.classList.add("visible");
  }

  const toast = document.getElementById("toastNotification");
  if (toast) {
    toast.textContent = message;
    toast.classList.add("show");
    if (conwayToastTimer) clearTimeout(conwayToastTimer);
    conwayToastTimer = setTimeout(() => {
      toast.classList.remove("show");
    }, 4500);
  }
}

/**
 * Recopila los artículos actuales sin coeficiente, los copia al portapapeles
 * y muestra confirmación visual para facilitar la solicitud de cambios en GitHub.
 * @returns {Promise<boolean>} true si se copiaron datos al portapapeles.
 */
async function copyConwayMissingItems() {
  const missingItems = getConwayMissingCoefficientItems();
  if (!missingItems.length) return false;

  const summary = buildConwayMissingSummary();
  const copiedOk = await copyTextToClipboard(summary);
  showConwayCopyConfirmation(missingItems.length, copiedOk);
  return copiedOk;
}

/**
 * Renderiza el listado de tarjetas Conway aplicando búsqueda y filtro de estado,
 * e incluye un banner superior cuando existen artículos sin coeficiente o con valor 0.
 */
function renderConwayProducts() {
  const container = document.getElementById("appContent");
  const query = document
    .getElementById("searchInput")
    .value.toLowerCase()
    .trim();

  const filtered = state.conwayItems.filter((item) => {
    const st = getConwayItemStatus(item);
    if (state.statusFilter === "pending" && st !== "pending") return false;
    if (state.statusFilter === "done" && st !== "done") return false;
    if (query) {
      const matchIng = item.ingredient.toLowerCase().includes(query);
      const matchRaw = item.rawIngredient.toLowerCase().includes(query);
      if (!matchIng && !matchRaw) return false;
    }
    return true;
  });

  const missingCount = getConwayMissingCoefficientItems().length;

  const bannerHtml =
    missingCount > 0
      ? `<div class="conway-warning-banner" role="status" onclick="copyConwayMissingItems()" title="Pulsa para copiar los productos sin coeficiente y solicitar cambios en GitHub">
          <div>
            ⚠️ Hay <strong>${missingCount}</strong> ${missingCount === 1 ? "artículo" : "artículos"} sin coeficiente asignado. Pulsa <strong>Editar</strong> en cada uno para configurarlo.
          </div>
          <div class="conway-warning-actions">
            <span class="conway-warning-hint">📋 Pulsa para copiar la lista y pegarla en GitHub</span>
            <button type="button" class="btn btn-outline btn-sm" onclick="event.stopPropagation(); openContactModal();">✉️ Solicitar cambios</button>
          </div>
          <div class="conway-warning-feedback" id="conwayBannerFeedback" aria-live="polite"></div>
        </div>`
      : "";

  if (filtered.length === 0) {
    container.innerHTML = `${bannerHtml}<div class="empty-state"><p>No hay ingredientes que coincidan con el filtro actual.</p></div>`;
    updateQuickBarVisibility();
    return;
  }

  const cardsHtml = filtered
    .map((item) => {
      const calc = computeConwayItem(item);
      const stockVal =
        item.stockAlmacen !== null
          ? formatSpanishDecimal(item.stockAlmacen)
          : "";
      const badgeInfo = getConwayStatusBadge(calc);

      const missingClass = !calc.hasValidCoef ? " conway-missing" : "";
      const missingHelpHtml = !calc.hasValidCoef
        ? `<div class="conway-missing-help">
            ⚠️ Este artículo no tiene coeficiente asignado. Pulsa <strong>✏️ Editar</strong> para añadirlo.
          </div>`
        : "";

      const safeConwayId = escapeHtml(
        typeof sanitizeEntityId === "function"
          ? sanitizeEntityId(item.id, "conway", 0)
          : item.id,
      );

      return `
      <div class="product-card conway-card ${calc.statusClass}${missingClass}" id="conway_card_${safeConwayId}">
        <div class="conway-header">
          <div class="conway-title-wrap">
            <div class="prod-name">${escapeHtml(item.ingredient)}</div>
            <div class="prod-meta">
              Cant. total: <strong>${formatConwayNumber(item.cantidadTotal)}</strong> ·
              Coef.: <strong>${formatConwayNumber(item.coeficiente)}</strong> ·
              Necesidad: <strong class="conway-need">${calc.hasValidCoef ? formatConwayNumber(calc.necesidad) : "—"}</strong>
            </div>
          </div>
          <button
            type="button"
            class="${badgeInfo.cls}"
            id="conway_badge_${safeConwayId}"
            data-conway-action="status"
            data-conway-id="${safeConwayId}"
          >${badgeInfo.text}</button>
        </div>

        <div class="conway-body">
          ${missingHelpHtml}
          <div class="conway-input-row">
            <div class="unit-field">
              <label for="conway_input_${safeConwayId}">Stock en almacén</label>
              <input
                id="conway_input_${safeConwayId}"
                type="text"
                inputmode="decimal"
                placeholder="—"
                value="${stockVal}"
                data-conway-field="stock"
                data-conway-id="${safeConwayId}"
              />
            </div>

            <div class="unit-field conway-result-field">
              <span class="conway-result-label">Resultado total</span>
              <div class="conway-result-box" id="conway_res_${safeConwayId}" role="status" aria-live="polite">
                ${calc.resultadoTotal !== null ? formatConwayNumber(calc.resultadoTotal) : "—"}
              </div>
            </div>
          </div>

          <div class="card-actions">
            <button class="btn btn-outline btn-sm" data-conway-action="clear" data-conway-id="${safeConwayId}">🧹 Limpiar</button>
            <button class="btn btn-outline btn-sm" data-conway-action="edit" data-conway-id="${safeConwayId}">✏️ Editar</button>
          </div>
        </div>
      </div>
    `;
    })
    .join("");

  container.innerHTML = bannerHtml + cardsHtml;
  updateQuickBarVisibility();
}

/**
 * Actualiza el stock en almacén de un artículo Conway y recalcula su estado.
 * Cuando silent es true (durante oninput), modifica el DOM de la tarjeta en sitio
 * en lugar de re-renderizar todo el listado para no perder el foco ni cerrar el teclado móvil.
 * @param {string} itemId Identificador del artículo.
 * @param {string|number|null} rawVal Valor introducido por el usuario.
 * @param {boolean} [silent=false] Si es true, evita reconstruir el HTML completo.
 */
function updateConwayStock(itemId, rawVal, silent = false) {
  const item = state.conwayItems.find((i) => i.id === itemId);
  if (!item) return;

  if (rawVal === "" || rawVal === null) {
    item.stockAlmacen = null;
  } else {
    const num = parseSpanishDecimal(rawVal);
    item.stockAlmacen = num === null ? null : Math.max(0, num);
  }

  saveToStorage({ stockId: itemId, stockValue: item.stockAlmacen });
  updateConwayCounters();

  if (!silent) {
    renderConwayProducts();
    return;
  }

  const card = document.getElementById(`conway_card_${itemId}`);
  if (card) {
    const calc = computeConwayItem(item);
    card.className = `product-card conway-card ${calc.statusClass}${!calc.hasValidCoef ? " conway-missing" : ""}`;

    const badge = document.getElementById(`conway_badge_${itemId}`);
    if (badge) {
      const badgeInfo = getConwayStatusBadge(calc);
      badge.textContent = badgeInfo.text;
      badge.className = badgeInfo.cls;
    }

    const resEl = document.getElementById(`conway_res_${itemId}`);
    if (resEl) {
      resEl.textContent =
        calc.resultadoTotal !== null
          ? formatConwayNumber(calc.resultadoTotal)
          : "—";
    }
  }
}

/**
 * Limpia el stock en almacén introducido para un artículo Conway concreto.
 * @param {string} itemId Identificador del artículo.
 */
function clearConwayStock(itemId) {
  const item = state.conwayItems.find((i) => i.id === itemId);
  if (!item) return;
  item.stockAlmacen = null;
  saveToStorage({ stockId: itemId, stockValue: null });
  updateConwayCounters();
  renderConwayProducts();
}

/**
 * Abre el modal de edición con los valores actuales de un artículo Conway.
 * @param {string} itemId Identificador del artículo.
 */
function openConwayEditModal(itemId) {
  const item = state.conwayItems.find((i) => i.id === itemId);
  if (!item) return;

  document.getElementById("conwayEditId").value = item.id;
  document.getElementById("conwayEditIngredient").value = item.ingredient;
  document.getElementById("conwayEditQty").value =
    item.cantidadTotal !== null
      ? formatSpanishDecimal(item.cantidadTotal)
      : "0";
  document.getElementById("conwayEditCoef").value =
    item.coeficiente !== null ? formatSpanishDecimal(item.coeficiente) : "0";
  document.getElementById("conwayEditStock").value =
    item.stockAlmacen !== null ? formatSpanishDecimal(item.stockAlmacen) : "";

  document.getElementById("conwayEditModal").classList.add("show");
}

/**
 * Cierra el modal de edición de artículos Conway.
 */
function closeConwayEditModal() {
  document.getElementById("conwayEditModal").classList.remove("show");
}

/**
 * Valida y guarda los cambios del modal de edición Conway tras confirmación del usuario.
 * @param {SubmitEvent} e Evento de envío del formulario.
 */
function saveConwayEdit(e) {
  e.preventDefault();
  const itemId = document.getElementById("conwayEditId").value;
  const item = state.conwayItems.find((i) => i.id === itemId);
  if (!item) return;

  const newIngredient = document
    .getElementById("conwayEditIngredient")
    .value.trim();
  const newQty = parseExcelNumber(
    document.getElementById("conwayEditQty").value,
  );
  const newCoef = parseExcelNumber(
    document.getElementById("conwayEditCoef").value,
  );
  const newStockRaw = document.getElementById("conwayEditStock").value.trim();
  const parsedStock =
    newStockRaw === "" ? null : parseExcelNumber(newStockRaw);
  const newStock =
    parsedStock !== null ? Math.max(0, parsedStock) : null;

  if (!newIngredient) {
    alert("El nombre del ingrediente no puede estar vacío.");
    return;
  }

  if (newQty === null || newCoef === null) {
    alert(
      "Introduce valores numéricos válidos para la cantidad total y el coeficiente (puedes usar coma o punto para decimales).",
    );
    return;
  }

  if (newStockRaw !== "" && parsedStock === null) {
    alert(
      "El stock en almacén debe ser un número válido (puedes usar coma o punto para decimales).",
    );
    return;
  }

  if (
    !confirm(
      `¿Confirmas guardar los cambios realizados en "${item.ingredient}"?`,
    )
  ) {
    return;
  }

  const safeQty = Math.max(0, newQty);
  const safeCoef = Math.max(0, newCoef);
  item.ingredient = newIngredient;
  item.cantidadTotal = safeQty;
  item.coeficiente = safeCoef;
  item.missingCoefficient = safeCoef === 0;
  item.stockAlmacen = newStock;
  item.isEdited = true;

  saveToStorage({
    stockId: item.id,
    stockValue: newStock,
    metadataChanged: true,
  });
  updateConwayCounters();
  closeConwayEditModal();
  renderConwayProducts();
}

// ==========================================
// VALIDACIÓN Y EXPORTACIÓN DE PEDIDO CONWAY
// ==========================================

let pendingConwayExportFormat = "excel";

/**
 * Comprueba si existen artículos pendientes (sin stock introducido o sin coeficiente válido)
 * antes de exportar Pedido Conway. Si no hay pendientes pasa directamente a la revisión
 * de novedades/cambios respecto a catalog.json; si los hay abre #conwayExportModal.
 * @param {"excel"|"pdf"} [format="excel"] Formato de salida solicitado.
 */
function checkBeforeConwayExport(format = "excel") {
  const items = getConwayItems();
  if (!items.length) {
    alert("No hay artículos en el Pedido Conway para exportar.");
    return;
  }

  pendingConwayExportFormat = format === "pdf" ? "pdf" : "excel";
  const formatLabel = pendingConwayExportFormat === "pdf" ? "PDF" : "Excel";

  let missingStock = 0;
  let missingCoef = 0;
  let pendingTotal = 0;

  items.forEach((item) => {
    const calc = computeConwayItem(item);
    if (!calc.hasStock) missingStock++;
    if (!calc.hasValidCoef) missingCoef++;
    if (getConwayItemStatus(item) === "pending") pendingTotal++;
  });

  if (pendingTotal === 0) {
    confirmConwayExport(false);
    return;
  }

  const descEl = document.getElementById("conwayExportModalDesc");
  if (descEl) {
    descEl.textContent = `Se han detectado artículos pendientes sin Stock en almacén o sin coeficiente antes de exportar el Pedido Conway a ${formatLabel}:`;
  }

  const statsEl = document.getElementById("conwayExportModalStats");
  if (statsEl) {
    const coefLine =
      missingCoef > 0
        ? `<div>• <strong>${missingCoef}</strong> ${missingCoef === 1 ? "artículo" : "artículos"} sin coeficiente válido (no se rellena con 0).</div>`
        : "";
    statsEl.innerHTML = `
      <div>• <strong>${missingStock}</strong> ${missingStock === 1 ? "artículo" : "artículos"} con Stock en almacén vacío.</div>
      ${coefLine}
      <div style="margin-top:6px; color:var(--muted);">Total de artículos pendientes: ${pendingTotal}</div>
    `;
  }

  const zeroBtn = document.getElementById("conwayExportZeroBtn");
  const blankBtn = document.getElementById("conwayExportBlankBtn");
  if (zeroBtn) {
    zeroBtn.textContent = `0️⃣ Rellenar vacíos a 0 y exportar ${formatLabel}`;
  }
  if (blankBtn) {
    blankBtn.textContent = `📄 Exportar ${formatLabel} dejando vacíos en blanco`;
  }

  const modal = document.getElementById("conwayExportModal");
  if (modal) modal.classList.add("show");
}

/**
 * Cierra el modal de revisión de pendientes previo a la exportación de Pedido Conway.
 */
function closeConwayExportModal() {
  const modal = document.getElementById("conwayExportModal");
  if (modal) modal.classList.remove("show");
}

/**
 * Cierra el modal de exportación Conway, limpia el buscador y muestra la pestaña Pendientes.
 */
function goToConwayPending() {
  closeConwayExportModal();
  const searchEl = document.getElementById("searchInput");
  if (searchEl) searchEl.value = "";
  setStatusFilter("pending");
}

/**
 * Ejecuta la exportación de Pedido Conway en el formato pendiente previa comprobación
 * de novedades y cambios respecto a catalog.json mediante el modal compartido.
 * @param {boolean} [fillZeros=false] Si es true, usa stock = 0 solo en la exportación (sin alterar localStorage).
 */
function confirmConwayExport(fillZeros = false) {
  closeConwayExportModal();
  const format = pendingConwayExportFormat === "pdf" ? "pdf" : "excel";
  const executeExport = () =>
    format === "pdf"
      ? exportConwayPdf(fillZeros)
      : exportConwayExcel(fillZeros);

  if (typeof runExportWithChangesCheck === "function") {
    runExportWithChangesCheck("conway", format, executeExport);
  } else {
    executeExport();
  }
}

/**
 * Genera y comparte/descarga el Excel resumen de Pedido Conway (_PEDIDO_CONWAY.xlsx).
 * Incluye la columna adicional "Pedido recomendado": entero redondeado hacia arriba
 * con Math.ceil si el resultado es > 0, 0 si es <= 0 (no requiere pedido), o celda vacía
 * si falta coeficiente o stock para evitar confundir filas incompletas con pedido cero.
 * Si fillZeros es true, sustituye stock vacío por 0 únicamente al calcular/exportar (no modifica state ni localStorage).
 * @param {boolean} [fillZeros=false] Si es true, aplica stock = 0 en artículos sin stock introducido.
 * @returns {Promise<void>}
 */
async function exportConwayExcel(fillZeros = false) {
  if (!state.conwayItems.length) return;

  const header = [
    "Ingrediente",
    "Cantidad total",
    "Coeficiente",
    "Stock en almacén",
    "Resultado total (Pedido)",
    "Pedido recomendado",
  ];

  const aoa = [header];
  state.conwayItems.forEach((item) => {
    const rawHasStock =
      item.stockAlmacen !== null &&
      item.stockAlmacen !== undefined &&
      !isNaN(item.stockAlmacen);
    const effectiveItem =
      !rawHasStock && fillZeros ? { ...item, stockAlmacen: 0 } : item;
    const calc = computeConwayItem(effectiveItem);

    let pedidoRecomendado = "";
    if (calc.hasValidCoef && calc.hasStock && calc.resultadoTotal !== null) {
      pedidoRecomendado =
        calc.resultadoTotal > 0 ? Math.ceil(calc.resultadoTotal) : 0;
    }

    const stockOut = rawHasStock
      ? item.stockAlmacen
      : fillZeros
        ? 0
        : "";

    aoa.push([
      sanitizeExcelText(item.ingredient),
      item.cantidadTotal,
      item.coeficiente,
      stockOut,
      calc.resultadoTotal !== null ? calc.resultadoTotal : "",
      pedidoRecomendado,
    ]);
  });

  const workbook = XLSX.utils.book_new();
  const worksheet = XLSX.utils.aoa_to_sheet(aoa);
  worksheet["!cols"] = [
    { wch: 42 },
    { wch: 15 },
    { wch: 18 },
    { wch: 18 },
    { wch: 24 },
    { wch: 20 },
  ];
  XLSX.utils.book_append_sheet(workbook, worksheet, "Pedido Conway");

  const baseName = state.fileName
    ? state.fileName.replace(/\.xlsx?$/i, "")
    : "conway";
  const outFileName = sanitizeFileName(
    `${baseName}_PEDIDO_CONWAY.xlsx`,
    "conway_PEDIDO_CONWAY.xlsx",
  );

  await shareOrDownloadWorkbook(workbook, outFileName);
}
