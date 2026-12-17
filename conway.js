// Lógica del modo Pedido Conway (.xlsx)

function parseExcelNumber(val) {
  if (val === null || val === undefined || val === "") return null;
  if (typeof val === "number") return isNaN(val) ? null : val;
  const cleaned = String(val).trim().replace(",", ".");
  if (!cleaned) return null;
  const num = Number(cleaned);
  return isNaN(num) ? null : num;
}

function round2(num) {
  return Math.round((num + Number.EPSILON) * 100) / 100;
}

function cleanFloat(num) {
  if (num === null || num === undefined || isNaN(num)) return null;
  return parseFloat(Number(num).toPrecision(12));
}

function formatConwayNumber(num) {
  if (num === null || num === undefined || isNaN(num)) return "—";
  return String(cleanFloat(num));
}

function parseConwayWorkbook(arrayBuffer, fileName) {
  const workbook = XLSX.read(arrayBuffer, { type: "array" });
  const firstSheetName = workbook.SheetNames[0];
  const worksheet = workbook.Sheets[firstSheetName];

  const rows = XLSX.utils.sheet_to_json(worksheet, {
    header: 1,
    defval: null,
  });

  if (!rows.length) {
    alert("El archivo Excel de Pedido Conway parece estar vacío.");
    return false;
  }

  const parsedItems = [];
  for (let r = 0; r < rows.length; r++) {
    const row = rows[r];
    if (!row || row[0] === null || row[0] === undefined) continue;

    const colA = String(row[0]).trim();
    if (!/^ingrediente\s*-/i.test(colA)) continue;

    const ingredient = colA.replace(/^ingrediente\s*-\s*/i, "").trim() || colA;
    const cantidadTotal = parseExcelNumber(row[5]);

    const codeMatch = ingredient.match(/\(([^)]+)\)\s*$/);
    const code = codeMatch ? codeMatch[1].trim() : "";

    let coeficiente = 0;
    if (
      code &&
      typeof DEFAULT_COEFFICIENTS !== "undefined" &&
      Object.prototype.hasOwnProperty.call(DEFAULT_COEFFICIENTS, code)
    ) {
      const dictVal = Number(DEFAULT_COEFFICIENTS[code]);
      if (!isNaN(dictVal) && dictVal !== 0) {
        coeficiente = dictVal;
      }
    }
    const missingCoefficient = coeficiente === 0;

    parsedItems.push({
      id: `conway_${r}`,
      rowIndex: r,
      code,
      rawIngredient: colA,
      ingredient,
      cantidadTotal: cantidadTotal !== null ? cantidadTotal : 0,
      coeficiente,
      missingCoefficient,
      stockAlmacen: null,
    });
  }

  if (!parsedItems.length) {
    alert(
      'No se encontraron filas válidas que comiencen por "Ingrediente - ..." en la columna A.',
    );
    return false;
  }

  state = {
    ...state,
    mode: "conway",
    fileName,
    workbookBase64: "",
    sheetName: firstSheetName,
    products: [],
    conwayItems: parsedItems,
    statusFilter: "all",
    openProductId: null,
    locationChanges: [],
  };

  saveToStorage();
  initUI();
  return true;
}

function computeConwayItem(item) {
  const cantidad = Number(item.cantidadTotal);
  const coef = Number(item.coeficiente);
  const hasValidCoef = !isNaN(coef) && coef !== 0;
  const necesidad =
    hasValidCoef && !isNaN(cantidad) ? round2(cantidad / coef) : null;

  const hasStock =
    item.stockAlmacen !== null &&
    item.stockAlmacen !== undefined &&
    !isNaN(item.stockAlmacen);

  let resultadoTotal = null;
  if (necesidad !== null && hasStock) {
    resultadoTotal = round2(necesidad - Number(item.stockAlmacen));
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

function getConwayItemStatus(item) {
  const calc = computeConwayItem(item);
  return calc.hasStock && calc.hasValidCoef ? "done" : "pending";
}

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

  const missingCount = state.conwayItems.filter(
    (item) => !computeConwayItem(item).hasValidCoef || item.missingCoefficient,
  ).length;

  const bannerHtml =
    missingCount > 0
      ? `<div class="conway-warning-banner" role="status">
          ⚠️ Hay <strong>${missingCount}</strong> ${missingCount === 1 ? "artículo" : "artículos"} sin coeficiente asignado. Pulsa <strong>Editar</strong> en cada uno para configurarlo.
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
      const stockVal = item.stockAlmacen !== null ? item.stockAlmacen : "";

      let resultBadgeText = "Pendiente";
      let resultBadgeClass = "badge";
      if (!calc.hasValidCoef) {
        resultBadgeText = "⚠️ Sin coeficiente";
        resultBadgeClass = "badge partial";
      } else if (calc.resultadoTotal !== null) {
        resultBadgeText = `Pedido: ${formatConwayNumber(calc.resultadoTotal)}`;
        if (calc.resultadoTotal > 0) resultBadgeClass = "badge ok";
        else if (calc.resultadoTotal < 0) resultBadgeClass = "badge danger";
      }

      const missingClass = !calc.hasValidCoef ? " conway-missing" : "";
      const missingHelpHtml = !calc.hasValidCoef
        ? `<div class="conway-missing-help">
            ⚠️ Este artículo no tiene coeficiente asignado. Pulsa <strong>✏️ Editar</strong> para añadirlo.
          </div>`
        : "";

      return `
      <div class="product-card conway-card ${calc.statusClass}${missingClass}" id="conway_card_${item.id}">
        <div class="conway-header">
          <div class="conway-title-wrap">
            <div class="prod-name">${escapeHtml(item.ingredient)}</div>
            <div class="prod-meta">
              Cant. total: <strong>${formatConwayNumber(item.cantidadTotal)}</strong> ·
              Coef.: <strong>${formatConwayNumber(item.coeficiente)}</strong> ·
              Necesidad: <strong class="conway-need">${calc.hasValidCoef ? formatConwayNumber(calc.necesidad) : "—"}</strong>
            </div>
          </div>
          <span class="${resultBadgeClass}" id="conway_badge_${item.id}">${resultBadgeText}</span>
        </div>

        <div class="conway-body">
          ${missingHelpHtml}
          <div class="conway-input-row">
            <div class="unit-field">
              <label for="conway_input_${item.id}">Stock en almacén</label>
              <input
                id="conway_input_${item.id}"
                type="number"
                inputmode="decimal"
                step="any"
                min="0"
                placeholder="—"
                value="${stockVal}"
                data-conway-id="${item.id}"
                onchange="updateConwayStock('${item.id}', this.value)"
                oninput="updateConwayStock('${item.id}', this.value, true)"
              />
            </div>

            <div class="conway-result-box">
              <span class="conway-result-label">Resultado total</span>
              <span class="conway-result-value" id="conway_res_${item.id}">
                ${calc.resultadoTotal !== null ? formatConwayNumber(calc.resultadoTotal) : "—"}
              </span>
            </div>
          </div>

          <div class="card-actions">
            <button class="btn btn-outline btn-sm" onclick="clearConwayStock('${item.id}')">Limpiar</button>
            <button class="btn btn-outline btn-sm" onclick="openConwayEditModal('${item.id}')">✏️ Editar</button>
          </div>
        </div>
      </div>
    `;
    })
    .join("");

  container.innerHTML = bannerHtml + cardsHtml;
  updateQuickBarVisibility();
}

function updateConwayStock(itemId, rawVal, silent = false) {
  const item = state.conwayItems.find((i) => i.id === itemId);
  if (!item) return;

  if (rawVal === "" || rawVal === null) {
    item.stockAlmacen = null;
  } else {
    const num = parseFloat(String(rawVal).replace(",", "."));
    item.stockAlmacen = isNaN(num) ? null : Math.max(0, num);
  }

  saveToStorage();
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
      if (!calc.hasValidCoef) {
        badge.textContent = "⚠️ Sin coeficiente";
        badge.className = "badge partial";
      } else if (calc.resultadoTotal !== null) {
        badge.textContent = `Pedido: ${formatConwayNumber(calc.resultadoTotal)}`;
        badge.className =
          calc.resultadoTotal > 0
            ? "badge ok"
            : calc.resultadoTotal < 0
              ? "badge danger"
              : "badge";
      } else {
        badge.textContent = "Pendiente";
        badge.className = "badge";
      }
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

function clearConwayStock(itemId) {
  const item = state.conwayItems.find((i) => i.id === itemId);
  if (!item) return;
  item.stockAlmacen = null;
  saveToStorage();
  updateConwayCounters();
  renderConwayProducts();
}

function openConwayEditModal(itemId) {
  const item = state.conwayItems.find((i) => i.id === itemId);
  if (!item) return;

  document.getElementById("conwayEditId").value = item.id;
  document.getElementById("conwayEditIngredient").value = item.ingredient;
  document.getElementById("conwayEditQty").value =
    item.cantidadTotal !== null ? item.cantidadTotal : 0;
  document.getElementById("conwayEditCoef").value =
    item.coeficiente !== null ? item.coeficiente : 0;
  document.getElementById("conwayEditStock").value =
    item.stockAlmacen !== null ? item.stockAlmacen : "";

  document.getElementById("conwayEditModal").classList.add("show");
}

function closeConwayEditModal() {
  document.getElementById("conwayEditModal").classList.remove("show");
}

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
  const newStockRaw = document.getElementById("conwayEditStock").value;
  const parsedStock =
    newStockRaw === "" ? null : parseExcelNumber(newStockRaw);
  const newStock =
    parsedStock !== null ? Math.max(0, parsedStock) : null;

  if (!newIngredient) {
    alert("El nombre del ingrediente no puede estar vacío.");
    return;
  }

  if (
    !confirm(
      `¿Confirmas guardar los cambios realizados en "${item.ingredient}"?`,
    )
  ) {
    return;
  }

  item.ingredient = newIngredient;
  item.cantidadTotal = newQty !== null ? newQty : 0;
  item.coeficiente = newCoef !== null ? newCoef : 0;
  item.missingCoefficient = item.coeficiente === 0;
  item.stockAlmacen = newStock;

  saveToStorage();
  updateConwayCounters();
  closeConwayEditModal();
  renderConwayProducts();
}

async function exportConwayExcel() {
  if (!state.conwayItems.length) return;

  const header = [
    "Ingrediente",
    "Cantidad total",
    "Coeficiente",
    "Stock en almacén",
    "Resultado total (Pedido)",
  ];

  const aoa = [header];
  state.conwayItems.forEach((item) => {
    const calc = computeConwayItem(item);
    aoa.push([
      item.ingredient,
      item.cantidadTotal,
      item.coeficiente,
      item.stockAlmacen !== null ? item.stockAlmacen : "",
      calc.resultadoTotal !== null ? calc.resultadoTotal : "",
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
  ];
  XLSX.utils.book_append_sheet(workbook, worksheet, "Pedido Conway");

  const baseName = state.fileName
    ? state.fileName.replace(/\.xlsx?$/i, "")
    : "conway";
  const outFileName = `${baseName}_PEDIDO_CONWAY.xlsx`;

  await shareOrDownloadWorkbook(workbook, outFileName);
}
