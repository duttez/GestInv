const STORAGE_KEY = "gestinv_inventario_v1";

let state = {
  fileName: "",
  workbookBase64: "",
  sheetName: "Sheet1",
  products: [],
  statusFilter: "all",
  openProductId: null,
};

window.addEventListener("DOMContentLoaded", () => {
  loadFromStorage();
  document
    .getElementById("fileInput")
    .addEventListener("change", handleFileUpload);
  document
    .getElementById("searchInput")
    .addEventListener("input", renderProducts);
  document
    .getElementById("familyFilter")
    .addEventListener("change", renderProducts);

  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
});

// 1. Lectura dinámica del Excel (.xlsx)
function handleFileUpload(e) {
  const file = e.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = function (evt) {
    const arrayBuffer = evt.target.result;
    const base64 = arrayBufferToBase64(arrayBuffer);
    const workbook = XLSX.read(arrayBuffer, { type: "array" });
    const firstSheetName = workbook.SheetNames[0];
    const worksheet = workbook.Sheets[firstSheetName];

    const rows = XLSX.utils.sheet_to_json(worksheet, {
      header: 1,
      defval: null,
    });
    if (rows.length < 2) {
      alert("El archivo Excel parece estar vacío.");
      return;
    }

    const parsedProducts = [];
    for (let r = 1; r < rows.length; r++) {
      const row = rows[r];
      const code = row[0] !== null ? String(row[0]).trim() : "";
      const name = row[1] !== null ? String(row[1]).trim() : "";
      if (!code && !name) continue;

      const family = row[2] !== null ? String(row[2]).trim() : "Sin familia";
      const subFamily = row[3] !== null ? String(row[3]).trim() : "";

      // Detectar dinámicamente parejas Cantidad (col 6, 8, 10...) + Unidad (col 7, 9, 11...)
      const formats = [];
      for (let c = 6; c < row.length; c += 2) {
        const unitLabel = row[c + 1];
        if (unitLabel !== null && String(unitLabel).trim() !== "") {
          const existingQty = row[c];
          formats.push({
            colIndex: c,
            unit: String(unitLabel).trim(),
            value:
              existingQty !== null && existingQty !== ""
                ? Number(existingQty)
                : null,
          });
        }
      }

      parsedProducts.push({
        id: `${code}_${r}`,
        rowIndex: r,
        code,
        name,
        family,
        subFamily,
        formats,
      });
    }

    state = {
      fileName: file.name,
      workbookBase64: base64,
      sheetName: firstSheetName,
      products: parsedProducts,
      statusFilter: "all",
      openProductId: parsedProducts.length > 0 ? parsedProducts[0].id : null,
    };

    saveToStorage();
    initUI();
  };
  reader.readAsArrayBuffer(file);
  e.target.value = "";
}

function initUI() {
  if (!state.products.length) return;

  document.getElementById("fileNameDisplay").textContent = state.fileName;
  document.getElementById("filterArea").style.display = "block";
  document.getElementById("footerBar").style.display = "flex";
  document.getElementById("resetBtn").style.display = "inline-flex";

  const families = [...new Set(state.products.map((p) => p.family))].sort();
  const familySelect = document.getElementById("familyFilter");
  familySelect.innerHTML = '<option value="">Todas las familias</option>';
  families.forEach((fam) => {
    const opt = document.createElement("option");
    opt.value = fam;
    opt.textContent = fam;
    familySelect.appendChild(opt);
  });

  updateCounters();
  renderProducts();
}

// 2. Estado de cada producto (pending | partial | completed)
function getProductStatus(product) {
  if (!product.formats.length) return "completed";
  const filledCount = product.formats.filter(
    (f) => f.value !== null && !isNaN(f.value),
  ).length;
  if (filledCount === 0) return "pending";
  if (filledCount < product.formats.length) return "partial";
  return "completed";
}

function updateCounters() {
  let pending = 0;
  let done = 0;
  state.products.forEach((p) => {
    const st = getProductStatus(p);
    if (st === "pending") pending++;
    else done++;
  });
  document.getElementById("countAll").textContent = state.products.length;
  document.getElementById("countPending").textContent = pending;
  document.getElementById("countDone").textContent = done;
}

function setStatusFilter(filter) {
  state.statusFilter = filter;
  document.querySelectorAll(".tab").forEach((t) => {
    t.classList.toggle("active", t.dataset.filter === filter);
  });
  renderProducts();
}

// 3. Renderizado de lista y campos dinámicos
function renderProducts() {
  const container = document.getElementById("appContent");
  const query = document
    .getElementById("searchInput")
    .value.toLowerCase()
    .trim();
  const family = document.getElementById("familyFilter").value;

  const filtered = state.products.filter((p) => {
    const status = getProductStatus(p);
    if (state.statusFilter === "pending" && status !== "pending") return false;
    if (state.statusFilter === "done" && status === "pending") return false;
    if (family && p.family !== family) return false;
    if (query) {
      const matchName = p.name.toLowerCase().includes(query);
      const matchCode = p.code.toLowerCase().includes(query);
      if (!matchName && !matchCode) return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    container.innerHTML = `<div class="empty-state"><p>No hay productos que coincidan con el filtro actual.</p></div>`;
    return;
  }

  container.innerHTML = filtered
    .map((p) => {
      const status = getProductStatus(p);
      const isOpen = state.openProductId === p.id;
      const filledFormats = p.formats.filter((f) => f.value !== null).length;

      const badgeText =
        status === "pending"
          ? `0/${p.formats.length}`
          : `✓ ${filledFormats}/${p.formats.length}`;

      const inputsHtml = p.formats
        .map(
          (f, idx) => `
      <div class="unit-field">
        <label>${escapeHtml(f.unit)}</label>
        <input
          type="number"
          inputmode="decimal"
          step="any"
          min="0"
          placeholder="—"
          value="${f.value !== null ? f.value : ""}"
          onchange="updateValue('${p.id}', ${idx}, this.value)"
          oninput="updateValue('${p.id}', ${idx}, this.value, true)"
        />
      </div>
    `,
        )
        .join("");

      return `
      <div class="product-card ${status} ${isOpen ? "open" : ""}" id="card_${p.id}">
        <div class="card-header" onclick="toggleCard('${p.id}')">
          <div>
            <div class="prod-name">${escapeHtml(p.name)}</div>
            <div class="prod-meta">Cód: ${escapeHtml(p.code)} · ${escapeHtml(p.family)}</div>
          </div>
          <span class="badge ${status !== "pending" ? "ok" : ""}">${badgeText}</span>
        </div>
        <div class="card-body">
          <div class="unit-grid">${inputsHtml}</div>
          <div class="card-actions">
            <button class="btn btn-outline btn-sm" onclick="clearProduct('${p.id}')">Limpiar</button>
            <button class="btn btn-primary btn-sm" onclick="setAllZero('${p.id}')">0️⃣ Marcar todo a 0</button>
          </div>
        </div>
      </div>
    `;
    })
    .join("");
}

function toggleCard(id) {
  state.openProductId = state.openProductId === id ? null : id;
  renderProducts();
}

function updateValue(prodId, formatIdx, rawVal, silent = false) {
  const prod = state.products.find((p) => p.id === prodId);
  if (!prod) return;

  if (rawVal === "" || rawVal === null) {
    prod.formats[formatIdx].value = null;
  } else {
    const num = parseFloat(String(rawVal).replace(",", "."));
    prod.formats[formatIdx].value = isNaN(num) ? null : num;
  }

  saveToStorage();
  updateCounters();

  if (!silent) {
    renderProducts();
  } else {
    const card = document.getElementById(`card_${prodId}`);
    if (card) {
      const status = getProductStatus(prod);
      card.className = `product-card ${status} open`;
      const badge = card.querySelector(".badge");
      const filled = prod.formats.filter((f) => f.value !== null).length;
      badge.textContent =
        status === "pending"
          ? `0/${prod.formats.length}`
          : `✓ ${filled}/${prod.formats.length}`;
      badge.className = `badge ${status !== "pending" ? "ok" : ""}`;
    }
  }
}

function setAllZero(prodId) {
  const prod = state.products.find((p) => p.id === prodId);
  if (!prod) return;
  prod.formats.forEach((f) => {
    if (f.value === null) f.value = 0;
  });
  saveToStorage();
  updateCounters();
  renderProducts();
}

function clearProduct(prodId) {
  const prod = state.products.find((p) => p.id === prodId);
  if (!prod) return;
  prod.formats.forEach((f) => (f.value = null));
  saveToStorage();
  updateCounters();
  renderProducts();
}

// 4. Comprobación previa antes de exportar
function checkBeforeExport() {
  let untouchedProducts = 0;
  let partialProducts = 0;
  let emptyCellsTotal = 0;

  state.products.forEach((p) => {
    const st = getProductStatus(p);
    if (st === "pending") untouchedProducts++;
    if (st === "partial") partialProducts++;
    p.formats.forEach((f) => {
      if (f.value === null) emptyCellsTotal++;
    });
  });

  if (emptyCellsTotal === 0) {
    exportExcel(false);
    return;
  }

  document.getElementById("modalStats").innerHTML = `
    <div>• <strong>${untouchedProducts}</strong> productos totalmente sin tocar.</div>
    <div>• <strong>${partialProducts}</strong> productos con algún formato secundario vacío.</div>
    <div style="margin-top:6px; color:var(--muted);">Total de celdas vacías: ${emptyCellsTotal}</div>
  `;
  document.getElementById("exportModal").classList.add("show");
}

function closeModal() {
  document.getElementById("exportModal").classList.remove("show");
}

function goToPending() {
  closeModal();
  document.getElementById("searchInput").value = "";
  document.getElementById("familyFilter").value = "";
  setStatusFilter("pending");
}

// 5. Generación del Excel final (compatible con compartir en Android e iOS)
async function exportExcel(fillZeros) {
  closeModal();

  const arrayBuffer = base64ToArrayBuffer(state.workbookBase64);
  const workbook = XLSX.read(arrayBuffer, { type: "array" });
  const worksheet = workbook.Sheets[state.sheetName];

  state.products.forEach((p) => {
    p.formats.forEach((f) => {
      let finalVal = f.value;
      if (finalVal === null && fillZeros) finalVal = 0;
      if (finalVal !== null) {
        const cellAddress = XLSX.utils.encode_cell({
          r: p.rowIndex,
          c: f.colIndex,
        });
        worksheet[cellAddress] = { t: "n", v: finalVal };
      }
    });
  });

  const outFileName =
    state.fileName.replace(/\.xlsx?$/i, "") + "_COMPLETADO.xlsx";

  const wbout = XLSX.write(workbook, { bookType: "xlsx", type: "array" });
  const blob = new Blob([wbout], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const file = new File([blob], outFileName, { type: blob.type });

  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({
        files: [file],
        title: outFileName,
      });
      return;
    } catch (err) {
      if (err.name === "AbortError") return;
    }
  }

  XLSX.writeFile(workbook, outFileName);
}

// Utilidades
function saveToStorage() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (err) {
    console.warn("Error guardando en localStorage:", err);
  }
}

function loadFromStorage() {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return;
  try {
    state = JSON.parse(raw);
    if (state.products && state.products.length > 0) {
      initUI();
    }
  } catch (e) {
    localStorage.removeItem(STORAGE_KEY);
  }
}

function resetInventory() {
  if (
    !confirm(
      "¿Seguro que quieres borrar el inventario actual de la memoria del teléfono?",
    )
  )
    return;
  localStorage.removeItem(STORAGE_KEY);
  location.reload();
}

function arrayBufferToBase64(buffer) {
  let binary = "";
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary);
}

function base64ToArrayBuffer(base64) {
  const binary = window.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function escapeHtml(str) {
  return String(str).replace(
    /[&<>"']/g,
    (m) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[m],
  );
}
