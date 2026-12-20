/**
 * Catálogo central de datos maestros y utilidades de ubicación para GestInv.
 * Carga de forma asíncrona el catálogo unificado desde catalog.json y centraliza
 * el acceso a ubicaciones (Inventario), coeficientes (Pedido Conway) y artículos
 * de inventario diario, además de las utilidades de normalización de zonas.
 */

const CATALOG_URL = './catalog.json';

// Catálogo unificado en memoria indexado por código de artículo.
let catalogData = {};
let catalogLoaded = false;
let catalogLoadPromise = null;

// Zonas habituales mostradas como chips de selección rápida al crear o editar productos.
const STANDARD_LOCATIONS = [
  'Apex',
  'Barra',
  'Cocina',
  'Congelador',
  'Delivery',
  'Nevera',
  'Oficina',
  'Secos',
  'Sótano',
];

/**
 * Descarga catalog.json, lo almacena en memoria y evita peticiones duplicadas.
 * @returns {Promise<Object>} Diccionario del catálogo cargado en memoria.
 */
async function loadCatalog() {
  if (catalogLoaded) return catalogData;
  if (catalogLoadPromise) return catalogLoadPromise;

  catalogLoadPromise = (async () => {
    try {
      const response = await fetch(CATALOG_URL);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} al cargar ${CATALOG_URL}`);
      }
      const data = await response.json();
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        throw new Error('El formato de catalog.json no es un objeto válido.');
      }
      catalogData = data;
      catalogLoaded = true;
      return catalogData;
    } catch (err) {
      console.error('Error cargando catalog.json:', err);
      catalogLoadPromise = null;
      return catalogData;
    }
  })();

  return catalogLoadPromise;
}

/**
 * Devuelve el catálogo completo cargado en memoria.
 * @returns {Object} Objeto indexado por código de artículo.
 */
function getCatalog() {
  return catalogData;
}

/**
 * Busca una entrada completa del catálogo tolerando ceros a la izquierda eliminados por Excel.
 * @param {string|number} code Código del artículo.
 * @returns {{code: string, entry: Object}|null} Entrada encontrada con su clave normalizada o null.
 */
function findCatalogEntry(code) {
  if (code === null || code === undefined) return null;
  const trimmed = String(code).trim();
  if (!trimmed) return null;
  if (Object.prototype.hasOwnProperty.call(catalogData, trimmed)) {
    return { code: trimmed, entry: catalogData[trimmed] };
  }
  if (/^\d+$/.test(trimmed) && trimmed.length < 4) {
    const padded = trimmed.padStart(4, '0');
    if (Object.prototype.hasOwnProperty.call(catalogData, padded)) {
      return { code: padded, entry: catalogData[padded] };
    }
  }
  return null;
}

/**
 * Busca la ubicación predefinida de un artículo a partir de su código.
 * Si no hay coincidencia exacta y el código es numérico corto, prueba rellenando
 * con ceros a la izquierda (4 dígitos), ya que Excel suele eliminar los ceros iniciales.
 * @param {string|number} code Código del artículo.
 * @returns {string|null} Ubicación encontrada o null si no existe o está vacía en el catálogo.
 */
function lookupDefaultLocation(code) {
  if (!code) return null;
  const trimmed = String(code).trim();
  if (Object.prototype.hasOwnProperty.call(catalogData, trimmed)) {
    const loc = catalogData[trimmed]?.ubicacion;
    return loc ? loc : null;
  }
  if (/^\d+$/.test(trimmed) && trimmed.length < 4) {
    const padded = trimmed.padStart(4, '0');
    if (Object.prototype.hasOwnProperty.call(catalogData, padded)) {
      const loc = catalogData[padded]?.ubicacion;
      return loc ? loc : null;
    }
  }
  return null;
}

/**
 * Obtiene la ubicación predefinida de un artículo (alias compatible de lookupDefaultLocation).
 * @param {string|number} code Código del artículo.
 * @returns {string|null} Ubicación encontrada o null si no existe.
 */
function getDefaultLocation(code) {
  return lookupDefaultLocation(code);
}

/**
 * Obtiene el coeficiente predefinido de un artículo para Pedido Conway.
 * Conserva el valor 0 cuando existe explícitamente en el catálogo (aviso "Sin coeficiente").
 * @param {string|number} code Código del artículo.
 * @returns {number|null} Coeficiente numérico o null si no existe o no está definido.
 */
function getDefaultCoefficient(code) {
  if (!code) return null;
  const trimmed = String(code).trim();
  if (!Object.prototype.hasOwnProperty.call(catalogData, trimmed)) {
    return null;
  }
  const rawCoef = catalogData[trimmed]?.coeficiente;
  if (rawCoef === null || rawCoef === undefined) {
    return null;
  }
  const num = Number(rawCoef);
  return isNaN(num) ? null : num;
}

/**
 * Devuelve todos los artículos del catálogo marcados para el inventario diario.
 * @returns {Array<{code: string, nombre: string, ubicacion: string, coeficiente: number|null, inventarioDiario: boolean}>}
 */
function getDailyInventoryItems() {
  return Object.entries(catalogData)
    .filter(([, entry]) => entry && entry.inventarioDiario === true)
    .map(([code, entry]) => ({ code, ...entry }));
}

/**
 * Divide una cadena de ubicaciones compuestas (separadas por "/") en zonas individuales
 * para poder filtrar por cualquier zona aunque el producto esté en varias.
 * @param {string} locationStr Cadena de ubicación (ej. "Secos / Barra").
 * @returns {string[]} Lista de zonas limpias y sin espacios sobrantes.
 */
function parseLocationTokens(locationStr) {
  if (!locationStr) return [];
  return String(locationStr)
    .split('/')
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * Normaliza una cadena de ubicación eliminando duplicados sin distinguir mayúsculas/minúsculas.
 * @param {string} locationStr Texto de ubicación introducido o leído del Excel.
 * @returns {string} Ubicación normalizada con formato "Zona1 / Zona2" o "Sin asignar".
 */
function normalizeLocationString(locationStr) {
  const tokens = parseLocationTokens(locationStr);
  if (!tokens.length) return 'Sin asignar';
  const unique = [];
  tokens.forEach((t) => {
    if (!unique.some((u) => u.toLowerCase() === t.toLowerCase())) {
      unique.push(t);
    }
  });
  return unique.join(' / ');
}
