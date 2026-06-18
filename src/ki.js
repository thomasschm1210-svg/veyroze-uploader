import { GoogleGenerativeAI, SchemaType } from '@google/generative-ai';
import fs from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';
import { mockKiAnalyze as runMock } from './mockKi.js';
import { sellerConfig } from '../config/seller.config.js';

const genAI = process.env.GEMINI_API_KEY
  ? new GoogleGenerativeAI(process.env.GEMINI_API_KEY)
  : null;

const PROMPT = `You are creating a Shopify listing from photos of ONE secondhand fashion item (any garment or accessory — jeans, trousers, shirt, t-shirt, jumper, dress, jacket, coat, shoes, sneakers, boots, bag, etc.).
The photos may include front/back shots, brand/size labels, care/wash tags (country of origin), close-ups of details or defects, and measurement photos (the item laid flat next to a ruler or tape measure).

Identify the item and return ONLY valid JSON, no markdown, no explanation:

{
  "brand": "brand name, e.g. Levi's, Nike, Zara — or 'Unbranded' if none visible",
  "category": "the garment type as a short noun, e.g. Jeans, T-Shirt, Hoodie, Jacket, Dress, Sneakers, Boots, Bag",
  "title": "a concise natural listing title: brand + key descriptor + category + size, e.g. \"Levi's 512 Bootcut Jeans W30/L32\" or \"Nike Air Max 90 Sneakers EU 42\"",
  "size": "the size exactly as written on the label, e.g. W30/L32, M, EU 42, UK 8, 38 — null if no size label is visible",
  "color": "main color in English, e.g. Black, Blue, Beige",
  "material": "main material from the care tag if visible, e.g. Cotton, Denim, Leather, Polyester — null if unknown",
  "condition": "one of: new with tags | excellent | very good | good | fair",
  "country_of_origin": "country from the care tag, e.g. Portugal, Turkey, China — null if not visible",
  "measurements": [
    {"label": "Waist", "value": 42, "unit": "cm"},
    {"label": "Inseam", "value": 78, "unit": "cm"}
  ],
  "defects": ["short notes on visible flaws, e.g. 'small stain on left cuff' — empty array if none"],
  "weight_grams": 600,
  "sku": "4-8 digit integer or null — ONLY from a handwritten number on a plastic bag/sticker. NEVER a printed number.",
  "is_new_with_tags": false,
  "confidence": "high | medium | low",
  "uncertain_fields": ["size", "country_of_origin"],
  "utility_image_indices": [2, 4],
  "measurement_image_indices": [1, 3],
  "product_image_order": [0, 1, 5]
}

Rules:
- category: pick the single most specific common garment noun — this becomes the Shopify product type.
- brand: read the MAIN brand from the largest brand/size label or front logo. Ignore licensee/manufacturer names printed in small text on the sewn-in care tag — those are not the brand. 'Unbranded' only if no brand is visible anywhere.
- title: write it like a human reseller would — brand first, then a distinguishing detail (model/fit/style), then the category, then the size. Keep it under ~70 characters.
- size: read it from the brand/size label exactly as printed, in the label's own system (W/L for jeans, S/M/L for tops, EU/UK for shoes). null if no size label is visible — do NOT infer size from measurements.
- measurements: read ONLY from photos where a ruler or tape measure lies flat against the item AND the number at the fabric edge is clearly legible. Do NOT estimate, multiply, add or subtract, and do NOT guess a number you cannot actually read. Return only the measurements relevant to THIS garment type and visible in the photos (jeans → Waist, Inseam, Leg opening; tops → Chest, Length, Sleeve; shoes → Insole length). Use [] if no readable ruler photo exists. Each entry: {label, value (number), unit (usually "cm")}.
- weight_grams: estimate shipping weight in grams from garment type and material (t-shirt ~200, jeans ~700, leather jacket ~1500, sneakers ~900).
- condition: 'new with tags' ONLY if an unworn item still has its original paper/cardboard hangtag attached. Otherwise grade by visible wear: excellent (barely worn), very good, good, or fair (clear wear).
- is_new_with_tags: true only if such an external hangtag is clearly visible.
- country_of_origin: read the "Made in ..." line from the sewn-in care/wash tag only. null if that tag is not photographed or not legible — never guess the country.
- material: read the fibre composition from the sewn-in care tag (e.g. "100% Cotton"). null if not legible.
- sku: a 4-8 digit handwritten number on a plastic bag or sticker, if present. Printed numbers on tags/labels/barcodes are NOT the SKU. null if none.
- confidence: 'high' only when brand and size are clearly read from a legible label. Use 'low' when the size label is missing/illegible or the photos are blurry — these items are sent to manual review.
- uncertain_fields: list the field names you are NOT confident about (any of: brand, category, title, size, color, material, condition, country_of_origin, sku, measurements). Empty array if everything was read clearly. Be honest — this drives which fields the human double-checks.
- utility_image_indices: 0-based indices of images that must NOT appear in the listing — photos showing only a ruler/tape measure, only a SKU bag/sticker, or only a care/wash tag. Do NOT exclude brand/size labels or detail shots. [] if none.
- measurement_image_indices: 0-based indices of ALL photos showing a ruler or tape measure against the item. [] if none.
- product_image_order: 0-based indices of the real product photos in the best listing order — overall front view first, then back, then detail/label/defect shots. Exclude ruler, SKU-bag and care-tag photos. [] if none.`;

// Erzwingt valides JSON direkt aus dem Modell (responseSchema). Ersetzt das
// fragile "return ONLY valid JSON"-Versprechen + Regex-Parsing: das Modell kann
// keine Markdown-Fences, kein Fließtext und keine falschen Typen mehr liefern.
const S = SchemaType;
const RESPONSE_SCHEMA = {
  type: S.OBJECT,
  properties: {
    brand:             { type: S.STRING },
    category:          { type: S.STRING },
    title:             { type: S.STRING },
    size:              { type: S.STRING, nullable: true },
    color:             { type: S.STRING, nullable: true },
    material:          { type: S.STRING, nullable: true },
    condition:         { type: S.STRING },
    country_of_origin: { type: S.STRING, nullable: true },
    measurements: {
      type: S.ARRAY,
      items: {
        type: S.OBJECT,
        properties: {
          label: { type: S.STRING },
          value: { type: S.NUMBER },
          unit:  { type: S.STRING },
        },
        required: ['label', 'value'],
      },
    },
    defects:                   { type: S.ARRAY, items: { type: S.STRING } },
    weight_grams:              { type: S.NUMBER, nullable: true },
    sku:                       { type: S.STRING, nullable: true },
    is_new_with_tags:          { type: S.BOOLEAN },
    confidence:                { type: S.STRING },
    uncertain_fields:          { type: S.ARRAY, items: { type: S.STRING } },
    utility_image_indices:     { type: S.ARRAY, items: { type: S.INTEGER } },
    measurement_image_indices: { type: S.ARRAY, items: { type: S.INTEGER } },
    product_image_order:       { type: S.ARRAY, items: { type: S.INTEGER } },
  },
  required: ['brand', 'category', 'title', 'condition', 'confidence', 'measurements', 'defects', 'utility_image_indices', 'measurement_image_indices', 'product_image_order'],
};

// For KI product analysis: resize to 800px (sufficient for label reading, reduces payload ~75%)
async function toKiInlinePart(filePath) {
  const buf = await sharp(filePath)
    .rotate()
    .resize(800, 800, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: 82 })
    .toBuffer();
  return { inlineData: { data: buf.toString('base64'), mimeType: 'image/jpeg' } };
}

const COUNTRY_DE = {
  'Afghanistan': 'Afghanistan', 'Albania': 'Albanien', 'Algeria': 'Algerien',
  'Bangladesh': 'Bangladesch', 'Belgium': 'Belgien', 'Bolivia': 'Bolivien',
  'Brazil': 'Brasilien', 'Bulgaria': 'Bulgarien', 'Cambodia': 'Kambodscha',
  'China': 'China', 'Colombia': 'Kolumbien', 'Croatia': 'Kroatien',
  'Czech Republic': 'Tschechien', 'Egypt': 'Ägypten', 'Ethiopia': 'Äthiopien',
  'France': 'Frankreich', 'Germany': 'Deutschland', 'Greece': 'Griechenland',
  'Hungary': 'Ungarn', 'India': 'Indien', 'Indonesia': 'Indonesien',
  'Iran': 'Iran', 'Italy': 'Italien', 'Japan': 'Japan',
  'Jordan': 'Jordanien', 'Kenya': 'Kenia', 'Madagascar': 'Madagaskar',
  'Malaysia': 'Malaysia', 'Mexico': 'Mexiko', 'Morocco': 'Marokko',
  'Myanmar': 'Myanmar', 'Netherlands': 'Niederlande', 'Nigeria': 'Nigeria',
  'Pakistan': 'Pakistan', 'Peru': 'Peru', 'Philippines': 'Philippinen',
  'Poland': 'Polen', 'Portugal': 'Portugal', 'Romania': 'Rumänien',
  'Serbia': 'Serbien', 'South Korea': 'Südkorea', 'Spain': 'Spanien',
  'Sri Lanka': 'Sri Lanka', 'Syria': 'Syrien', 'Taiwan': 'Taiwan',
  'Thailand': 'Thailand', 'Tunisia': 'Tunesien', 'Turkey': 'Türkei',
  'Türkiye': 'Türkei', 'Ukraine': 'Ukraine',
  'United States': 'USA', 'United States of America': 'USA', 'USA': 'USA',
  'Vietnam': 'Vietnam',
  'Rumanien':  'Rumänien',
  'Turkei':    'Türkei',    'Tuerkei':    'Türkei',
  'Sudkorea':  'Südkorea',  'Suedkorea':  'Südkorea',
  'Agypten':   'Ägypten',   'Aegypten':   'Ägypten',
  'Athiopien': 'Äthiopien', 'Aethiopien': 'Äthiopien',
};

function toGermanCountry(name) {
  if (!name) return name;
  return COUNTRY_DE[name] || COUNTRY_DE[name.trim()] || name;
}

function buildFashionTitle(brand, category, color, size) {
  const hasBrand = brand && !['unbranded', 'unknown'].includes(brand.toLowerCase());
  const parts = [hasBrand ? brand : null, color, category].filter(Boolean);
  const base  = parts.join(' ').trim() || (category || 'Item');
  return size ? `${base} (${size})` : base;
}

function formatCondition(val) {
  if (typeof val === 'string' && val.toLowerCase().trim() === 'new with tags') return 'new with tags';
  const n = parseFloat(val);
  if (isNaN(n)) return null;
  return n >= 10 ? 'top' : `${n}/10`;
}

function conditionFromText(val) {
  if (typeof val === 'string' && val.toLowerCase().trim() === 'new with tags') return 'new with tags';
  if (typeof val === 'number') return Math.round(Math.min(10, Math.max(0.5, val)) * 2) / 2;
  const map = { 'top': 10, 'excellent': 9.5, 'very good': 9, 'good': 8, 'acceptable': 6.5, 'fair': 6 };
  return map[String(val).toLowerCase().trim()] ?? null;
}

function buildFashionDescription({ brand, category, material, condition, size, measurements, defects }) {
  const hasBrand = brand && !['unbranded', 'unknown'].includes(brand.toLowerCase());
  const lines = [`${hasBrand ? brand + ' ' : ''}${category || ''}`.trim() || 'Secondhand item', ''];
  if (size)     lines.push(`Size: ${size}`);
  if (material) lines.push(`Material: ${material}`);
  const cond = formatCondition(condition);
  if (cond)     lines.push(`Condition: ${cond}`);
  const meas = Array.isArray(measurements) ? measurements.filter(m => m && m.value != null) : [];
  if (meas.length) {
    lines.push('', 'Measurements:');
    for (const m of meas) lines.push(`  ${m.label}: ${m.value}${m.unit || 'cm'}`);
  }
  const flaws = Array.isArray(defects) ? defects.filter(Boolean) : [];
  if (flaws.length) lines.push('', `Notes: ${flaws.join('; ')}`);
  return lines.join('\n');
}

const MODELS = ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-2.5-flash-lite', 'gemini-flash-latest'];

// Globale Modell-Blacklist: ein Modell, das in den letzten 30s mit 503/500/Timeout
// gefallen ist, wird von allen parallelen Workern übersprungen. Spart bei großen
// Uploads zweistellig Sekunden, weil nicht jeder Chunk denselben kaputten Modellpfad
// neu durchprobieren muss.
const modelBlacklist = new Map(); // modelName → expiresAt (ms)
const MODEL_BLACKLIST_TTL_MS = 30_000;

function isModelBlacklisted(name) {
  const exp = modelBlacklist.get(name);
  if (!exp) return false;
  if (Date.now() > exp) { modelBlacklist.delete(name); return false; }
  return true;
}
function blacklistModel(name) {
  modelBlacklist.set(name, Date.now() + MODEL_BLACKLIST_TTL_MS);
}
function clearModelBlacklist(name) {
  modelBlacklist.delete(name);
}

// Hard-Quota-Breaker: Sobald EIN Call ein 429 auch nach dem 3.5s-Retry behält, ist
// es das Tages-Limit (kein transientes Throttling). Dann scheitern alle weiteren
// Calls SOFORT (ohne 3.5s-Retry) — sonst wartet ein quota-blockierter Lauf
// minutenlang (3.5s × Modelle × Bilder) auf ein Ergebnis, das sicher "Tageslimit"
// lautet. Nach der TTL wird wieder normal versucht (Quota könnte zurückgesetzt sein).
let hardQuotaTrippedAt = 0;
const HARD_QUOTA_TTL_MS = 60_000;
function isHardQuotaTripped() {
  if (!hardQuotaTrippedAt) return false;
  if (Date.now() - hardQuotaTrippedAt > HARD_QUOTA_TTL_MS) { hardQuotaTrippedAt = 0; return false; }
  return true;
}
function tripHardQuota() { hardQuotaTrippedAt = Date.now(); }

// ── KI-Profiling ────────────────────────────────────────────────────────────
// Zentrale Zähler für ALLE Gemini-Calls. Eingehängt im einzigen Chokepoint
// (callGeminiModel). Macht aus "fühlt sich langsam an" harte Zahlen: Anzahl
// Calls, Summe der API-Latenz (über parallele Worker addiert), und wie viel
// Zeit in Quota-Retries/Timeouts/5xx verloren geht — aufgeschlüsselt nach Zweck
// (purpose, aktuell nur 'ki-analyse'). Wird pro Lauf via resetKiMetrics() genullt
// und nach dem Lauf via getKiMetrics() ausgelesen.
const kiMetrics = { calls: 0, totalMs: 0, ok: 0, quota429: 0, timeouts: 0, serverErr: 0, retries: 0, byPurpose: {} };

export function resetKiMetrics() {
  Object.assign(kiMetrics, { calls: 0, totalMs: 0, ok: 0, quota429: 0, timeouts: 0, serverErr: 0, retries: 0 });
  kiMetrics.byPurpose = {};
}
export function getKiMetrics() { return kiMetrics; }

function recordKiCall(purpose, startMs, res) {
  const ms = Date.now() - startMs;
  const p  = (kiMetrics.byPurpose[purpose] ||= { calls: 0, ms: 0, ok: 0, quota429: 0, timeouts: 0, serverErr: 0 });
  kiMetrics.calls++; kiMetrics.totalMs += ms;
  p.calls++;        p.ms += ms;
  if (res.ok)                       { kiMetrics.ok++;        p.ok++; }
  else if (res.status === 429)      { kiMetrics.quota429++;  p.quota429++; }
  else if (res.isTimeout)           { kiMetrics.timeouts++;  p.timeouts++; }
  else if (res.status >= 500)       { kiMetrics.serverErr++; p.serverErr++; }
  return res;
}

// Aufruf eines Gemini-Modells mit schnellem Fallback.
// - 503/500/502/Timeout/Unknown → sofort nächstes Modell (Blacklist 30s)
// - 429 → kurzer Retry-Versuch nach 3500ms (Gemini empfiehlt ~3s), dann nächstes Modell
// - 404 (Modell unbekannt) → sofort nächstes Modell
// Blacklisten NUR bei echter Server-Überlastung / Nicht-Verfügbarkeit (5xx, 404).
// NICHT bei Timeout (kommt meist vom großen Payload, nicht vom toten Modell) und
// NICHT bei 429 (Quota/Throttling). Sonst löst ein einzelner langsamer Call eine
// Blacklist-Kaskade aus, die alle parallelen Worker mitreißt und den Lauf killt.
function shouldBlacklist(status, isTimeout) {
  if (isTimeout) return false;
  return status === 404 || (status >= 500 && status < 600);
}

async function callGeminiModel(modelName, contents, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? GEMINI_TIMEOUT_MS;
  const purpose   = opts.purpose ?? 'ki-analyse';
  const t0        = Date.now();
  const model = genAI.getGenerativeModel({
    model: modelName,
    ...(opts.config ? { generationConfig: opts.config } : {}),
  });
  try {
    const result = await withTimeout(model.generateContent(contents), timeoutMs);
    clearModelBlacklist(modelName);
    return recordKiCall(purpose, t0, { ok: true, text: result.response.text().trim() });
  } catch (err) {
    const status = err?.status;
    if (status === 429) {
      // Quota schon als hart erkannt → sofort scheitern statt 3.5s zu warten.
      if (isHardQuotaTripped()) {
        return recordKiCall(purpose, t0, { ok: false, status: 429, error: err, isQuota: true });
      }
      // Sonst: einmal 3.5s warten + Retry (fängt transientes Throttling ab).
      kiMetrics.retries++;
      await new Promise(r => setTimeout(r, 3500));
      try {
        const result = await withTimeout(model.generateContent(contents), timeoutMs);
        clearModelBlacklist(modelName);
        return recordKiCall(purpose, t0, { ok: true, text: result.response.text().trim() });
      } catch (err2) {
        // 429 auch nach Retry = Tages-Limit → Breaker für den Rest des Laufs aktivieren.
        if (err2?.status === 429) tripHardQuota();
        if (shouldBlacklist(err2?.status, err2?.isTimeout)) blacklistModel(modelName);
        return recordKiCall(purpose, t0, { ok: false, status: err2?.status, error: err2, isTimeout: err2?.isTimeout, isQuota: err2?.status === 429 });
      }
    }
    if (shouldBlacklist(status, err?.isTimeout)) blacklistModel(modelName);
    return recordKiCall(purpose, t0, { ok: false, status, error: err, isTimeout: err?.isTimeout });
  }
}

async function callGemini(imageParts) {
  const contents = [PROMPT, ...imageParts];
  const cfg = {
    config: { temperature: 0, responseMimeType: 'application/json', responseSchema: RESPONSE_SCHEMA },
    timeoutMs: KI_TIMEOUT_MS, purpose: 'ki-analyse',
  };
  let lastError = null;
  let allQuota  = true;
  let totalAttempted = 0;

  // 1. Runde respektiert die Blacklist. Wenn dadurch KEIN Modell versucht wurde
  // (alle transient gesperrt, z.B. durch parallele Worker), folgt eine 2. Runde,
  // die die Blacklist ignoriert — besser ein später Erfolg als ein toter Lauf.
  for (const ignoreBlacklist of [false, true]) {
    let attempted = 0;
    for (const modelName of MODELS) {
      if (!ignoreBlacklist && isModelBlacklisted(modelName)) continue;
      attempted++; totalAttempted++;
      const res = await callGeminiModel(modelName, contents, cfg);
      if (res.ok) return res.text;
      if (res.status !== 429) allQuota = false;
      lastError = res.error;
    }
    if (attempted > 0) break;
  }

  if (totalAttempted > 0 && allQuota) {
    const err = new Error('Gemini-API Tageslimit erreicht (Free-Tier). Bitte später erneut versuchen oder Billing aktivieren.');
    err.isQuotaError = true;
    throw err;
  }
  throw lastError || new Error('Alle Gemini-Modelle nicht erreichbar. Bitte später erneut versuchen.');
}

const GEMINI_TIMEOUT_MS     = 15_000;  // Default-Timeout (Fallback)
// KI-Calls schicken bis zu ~10 Bilder bei 800px — großer Payload. 15s reichten
// nicht und lösten Timeouts + Kaskaden aus.
const KI_TIMEOUT_MS         = 45_000;

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error('timeout'), { isTimeout: true })), ms)),
  ]);
}

const MAX_KI_IMAGES = 50;
const LABEL_RE = /label|tag|badge|patch|etikett|waist|bund|ruler|mass|cm|meas/i;

function selectKiImages(imageFiles) {
  if (imageFiles.length <= MAX_KI_IMAGES) return imageFiles;
  const selected = new Set([0, imageFiles.length - 1]);
  for (let i = 0; i < imageFiles.length && selected.size < MAX_KI_IMAGES; i++) {
    if (LABEL_RE.test(path.basename(imageFiles[i]))) selected.add(i);
  }
  const step = Math.max(1, Math.floor(imageFiles.length / MAX_KI_IMAGES));
  for (let i = 0; i < imageFiles.length && selected.size < MAX_KI_IMAGES; i += step) {
    selected.add(i);
  }
  return [...selected].sort((a, b) => a - b).map(i => imageFiles[i]);
}

// Lädt die KI-Bilddaten in den Speicher (base64). MUSS abgeschlossen sein, BEVOR
// die Kompression die Quelldateien in-place überschreibt — sonst liest sharp eine
// halb-ersetzte Datei und die KI bekommt ein korruptes Bild (intermittierender Defekt).
export async function prepareKiImages(imageFiles) {
  if (!genAI) return null;
  const files = selectKiImages(imageFiles.slice(0, 90));
  const imageParts = await Promise.all(files.map(toKiInlinePart));
  return { files, imageParts };
}

export async function mockKiAnalyze(imageFiles, opts = {}) {
  if (!genAI) return runMock(imageFiles);

  const { files, imageParts } = opts.prepared || await prepareKiImages(imageFiles);

  const raw = await callGemini(imageParts);

  let extracted;
  try {
    extracted = JSON.parse(raw);
  } catch {
    const match = raw.match(/\{[\s\S]*\}/);
    extracted = match ? JSON.parse(match[0]) : {};
  }

  const measIdx = Array.isArray(extracted.measurement_image_indices)
    ? extracted.measurement_image_indices.filter(i => Number.isInteger(i) && i >= 0 && i < files.length).sort((a, b) => a - b)
    : [];

  const {
    brand         = 'Unbranded',
    category      = null,
    title         = null,
    size          = null,
    color         = null,
    material      = null,
    condition: conditionRaw = null,
    measurements: rawMeasurements = [],
    defects       = [],
    country_of_origin = null,
    weight_grams  = null,
    sku           = null,
    is_new_with_tags = false,
    confidence    = 'medium',
    uncertain_fields = [],
    utility_image_indices = [],
    product_image_order = [],
  } = extracted;

  const uncertainFields = Array.isArray(uncertain_fields)
    ? uncertain_fields.filter(f => typeof f === 'string')
    : [];

  const measurements = Array.isArray(rawMeasurements)
    ? rawMeasurements
        .filter(m => m && m.label != null && m.value != null)
        .map(m => ({ label: String(m.label), value: m.value, unit: m.unit || 'cm' }))
    : [];

  const utilitySet = new Set(Array.isArray(utility_image_indices) ? utility_image_indices : []);
  const measSet    = new Set(measIdx);
  const orderList  = Array.isArray(product_image_order)
    ? product_image_order.filter(i => Number.isInteger(i) && i >= 0 && i < files.length && !utilitySet.has(i) && !measSet.has(i))
    : [];

  // Indizes von `files` (KI-Subset) auf `imageFiles` (volles Set der Gruppe) mappen.
  // So bleiben auch bei >8 Fotos/Produkt alle hochgeladenen Bilder im Output.
  const filesToInputIdx = files.map(f => imageFiles.indexOf(f));
  const inputUtilitySet = new Set(
    [...utilitySet, ...measSet].map(i => filesToInputIdx[i]).filter(i => i >= 0)
  );

  // KI-Order zuerst (Front, Back, Badge, Patch), dann verbleibende echte Produktfotos.
  const orderedInputIdx = orderList
    .map(i => filesToInputIdx[i])
    .filter(i => i >= 0 && !inputUtilitySet.has(i));
  const seen = new Set(orderedInputIdx);
  const remaining = imageFiles
    .map((_, i) => i)
    .filter(i => !inputUtilitySet.has(i) && !seen.has(i));
  const productFiles = [...orderedInputIdx, ...remaining]
    .map(i => imageFiles[i])
    .filter(Boolean);

  // SKU aus dem KI-Ergebnis (Etikett). SKUs sind IMMER rein numerisch.
  const validSku = (typeof sku === 'string' || typeof sku === 'number') && /^\d{4,8}$/.test(String(sku).trim())
    ? String(sku).trim()
    : null;

  const newWithTags = is_new_with_tags === true;
  const condition = newWithTags ? 'new with tags' : (conditionFromText(conditionRaw) ?? 9);
  const hsCode = newWithTags ? sellerConfig.hsCode.newWithTags : sellerConfig.hsCode.default;

  // Ordnername bestimmt Steuer + Tag (Plug-Ordner = taxable)
  const folderName  = opts.folderName || '';
  const isPlug      = /plug/i.test(folderName);
  const taxable     = isPlug;
  const taxTag      = isPlug ? sellerConfig.tags.plug : sellerConfig.tags.diff;

  const tags = [...sellerConfig.tags.base, taxTag];
  if (size && sellerConfig.tags.addSizeTag) tags.push(size);
  if (newWithTags) tags.push(sellerConfig.tags.newWithTags);

  const collections = [...sellerConfig.collections.base];

  const weight = Number.isFinite(weight_grams) && weight_grams > 0
    ? Math.round(weight_grams) / 1000
    : sellerConfig.shipping.defaultWeightKg;

  const productType     = category || sellerConfig.productType;
  const titel_vorschlag = (typeof title === 'string' && title.trim())
    ? title.trim()
    : buildFashionTitle(brand, category, color, size);
  const beschreibung    = buildFashionDescription({ brand, category, material, condition, size, measurements, defects });

  const konfidenzMap = { high: 'hoch', medium: 'mittel', low: 'niedrig' };

  return {
    // Anzeige (Pipeline + UI)
    produkttyp:      productType,
    kategorie:       productType,
    marke:           brand,
    farbe:           color,
    material,
    groesse:         size,
    modell:          null,
    stil:            null,
    zustand:         condition,
    titel_vorschlag,
    beschreibung,
    konfidenz:       konfidenzMap[confidence] || 'mittel',
    confidence,
    uncertain_fields: uncertainFields,
    collection:      sellerConfig.collections.base[0] || null,

    // Listing-Felder (Shopify-Upload)
    brand,
    category:        productType,
    color,
    size,
    size_label:      size,
    size_corrected:  size,
    condition,
    measurements,
    defects,
    country_of_origin: toGermanCountry(country_of_origin) || sellerConfig.countryOfOriginFallback,
    sku: validSku,
    taxable,
    tags,
    collections,
    shipping_weight_kg: weight,
    hs_code:         hsCode,
    is_new_with_tags: newWithTags,
    suggested_price: null,
    preis_eur:       null,
    product_images:  productFiles,
    measurement_images: measIdx.map(i => imageFiles[filesToInputIdx[i]] ?? files[i]).filter(Boolean),
  };
}
