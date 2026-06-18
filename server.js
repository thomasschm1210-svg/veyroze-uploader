import 'dotenv/config';
import express from 'express';
import multer  from 'multer';
import path    from 'path';
import fs      from 'fs';
import { fileURLToPath } from 'url';
import { runPipeline } from './src/pipeline.js';
import { groupImages }  from './src/groupImages.js';
import { initRegistry } from './src/deduplicator.js';
import { createShopifyDraft } from './src/shopify.js';
import { securityCheck, securityHeaders } from './src/security/index.js';
import { sellerConfig } from './config/seller.config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UPLOAD_DIR = path.join(__dirname, 'uploads');
const PUBLIC_DIR = path.join(__dirname, 'public');

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// ── Seller-Config-Overrides (aus der Settings-UI) ────────────────────────────
// Editierbare Werte landen in einer separaten JSON-Datei und werden über die
// (per import geteilte) Live-sellerConfig gelegt — keine riskante Manipulation
// der JS-Config. Mutation der geteilten Objekt-Referenz wirkt sofort in allen
// Modulen (ki.js, csvExport.js, pipeline.js …).
const OVERRIDES_FILE = path.join(__dirname, 'config', 'seller.overrides.json');

function deepMerge(target, src) {
  for (const k of Object.keys(src)) {
    const v = src[k];
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      target[k] = (target[k] && typeof target[k] === 'object') ? target[k] : {};
      deepMerge(target[k], v);
    } else target[k] = v;
  }
  return target;
}

function loadOverrides() {
  try { return JSON.parse(fs.readFileSync(OVERRIDES_FILE, 'utf8')); }
  catch { return {}; }
}

// Beim Start persistierte Overrides anwenden.
deepMerge(sellerConfig, loadOverrides());

function publicConfig() {
  return {
    appName:          sellerConfig.appName,
    currency:         sellerConfig.currency,
    language:         sellerConfig.language,
    dbName:           sellerConfig.dbName,
    vendor:           sellerConfig.vendor,
    productType:      sellerConfig.productType,
    statusDefault:    sellerConfig.statusDefault,
    locationName:     sellerConfig.inventory?.locationName ?? '',
    tagDiff:          sellerConfig.tags?.diff ?? '',
    tagPlug:          sellerConfig.tags?.plug ?? '',
    countryFallback:  sellerConfig.countryOfOriginFallback ?? '',
    skuAutoGenerate:  sellerConfig.sku?.autoGenerate ?? false,
    skuStart:         sellerConfig.sku?.start ?? 10001,
    shopifyConnected: Boolean(process.env.SHOPIFY_SHOP && process.env.SHOPIFY_TOKEN),
    aiActive:         Boolean(process.env.GEMINI_API_KEY),
  };
}

const app = express();
app.use(securityHeaders());
app.use(express.static(PUBLIC_DIR, {
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.html')) {
      res.setHeader('Cache-Control', 'no-store, must-revalidate');
    }
  },
}));


// ── SSE clients keyed by runId ──────────────────────────────────────────────
const sseClients = new Map();

app.get('/api/progress/:runId', (req, res) => {
  res.setHeader('Content-Type',  'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection',    'keep-alive');
  res.flushHeaders();
  sseClients.set(req.params.runId, res);
  req.on('close', () => sseClients.delete(req.params.runId));
});

function sendEvent(runId, event, data) {
  const client = sseClients.get(runId);
  if (client) client.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function makeProgressClass(runId) {
  return class {
    constructor(total, label) {
      this._n = 0; this._total = total; this._label = label;
    }
    setPhase(phase) { sendEvent(runId, 'phase', { phase }); }
    tick(msg) {
      this._n++;
      sendEvent(runId, 'progress', {
        label: this._label, done: this._n, total: this._total,
        msg: String(msg || ''), pct: Math.round((this._n / this._total) * 100),
      });
    }
    done() { sendEvent(runId, 'phase-done', { label: this._label }); }
  };
}

// ── Serve uploaded/processed images ───────────────────────────────────────
app.get('/api/image/:runId/*path', async (req, res) => {
  const imgPath = [].concat(req.params.path).join('/');
  const sec = await securityCheck({ phase: 'http', ip: req.ip, path: imgPath });
  if (sec.block) return res.status(sec.status).json(sec.body);

  const abs  = path.join(UPLOAD_DIR, req.params.runId, imgPath);
  const safe = path.resolve(abs);
  if (!safe.startsWith(path.resolve(UPLOAD_DIR))) return res.status(403).end();
  if (!fs.existsSync(safe)) return res.status(404).end();
  res.sendFile(safe);
});

// ── Multer: Bilder in runId-Unterordner ────────────────────────────────────
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const dir = path.join(UPLOAD_DIR, req.body.runId || 'default');
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    const safe = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_');
    const dir   = path.join(UPLOAD_DIR, req.body.runId || 'default');
    let name = safe;
    let counter = 1;
    while (fs.existsSync(path.join(dir, name))) {
      const ext = path.extname(safe);
      name = `${path.basename(safe, ext)}_${counter++}${ext}`;
    }
    cb(null, name);
  },
});
const upload = multer({ storage, limits: { fileSize: 50 * 1024 * 1024 } });

// ── POST /api/upload ──────────────────────────────────────────────────────
app.post('/api/upload', upload.array('images'), async (req, res) => {
  const secHttp = await securityCheck({ phase: 'http', ip: req.ip });
  if (secHttp.block) return res.status(secHttp.status).json(secHttp.body);

  if (!req.files?.length) return res.status(400).json({ error: 'Keine Bilder' });
  res.json({
    count: req.files.length,
    runId: req.body.runId,
    files: req.files.map(f => f.filename),
  });
});

// ── POST /api/run ─────────────────────────────────────────────────────────
app.post('/api/run', express.json(), async (req, res) => {
  const secHttp = await securityCheck({ phase: 'http', ip: req.ip });
  if (secHttp.block) return res.status(secHttp.status).json(secHttp.body);

  const { runId, groups: rawGroups, folderName } = req.body;
  if (!runId) return res.status(400).json({ error: 'runId fehlt' });

  const runDir = path.join(UPLOAD_DIR, runId);
  if (!fs.existsSync(runDir)) return res.status(400).json({ error: 'runDir nicht gefunden' });

  res.json({ started: true });

  try {
    // Die Gruppierung aus dem UI (ein Array pro Produkt) ist die Wahrheit und wird
    // 1:1 an die Pipeline durchgereicht — keine KI-Trennbild-Erkennung mehr. Ohne
    // explizite Gruppen gilt: ganzer Ordner = ein Produkt.
    let imageGroups;
    if (rawGroups?.length) {
      imageGroups = rawGroups
        .map(grp => (grp || [])
          .map(name => path.join(runDir, name))
          .filter(p => fs.existsSync(p)))
        .filter(grp => grp.length > 0);
    } else {
      const { groups: g } = await groupImages(runDir);
      imageGroups = g;
    }

    const imageCount = imageGroups.reduce((sum, g) => sum + g.length, 0);
    if (!imageCount) {
      sendEvent(runId, 'error', { msg: 'Keine Bilder verarbeitbar' });
      return;
    }

    sendEvent(runId, 'start', { images: imageCount });

    initRegistry(runDir);

    const toUrl = (f) => f && fs.existsSync(f)
      ? `/api/image/${runId}/${path.relative(runDir, f).split(path.sep).join('/')}`
      : null;

    const mapPaths = (p) => ({
      ...p,
      thumbnail: toUrl(p.thumbnail),
      images: (p.images || []).map(toUrl).filter(Boolean),
      allImages: (p.allImages || []).map(toUrl).filter(Boolean),
      measurementImages: (p.measurementImages || []).map(toUrl).filter(Boolean),
    });

    const result = await runPipeline(imageGroups, runDir, {
      ProgressClass: makeProgressClass(runId),
      folderName: folderName || '',
      onProduct: (p) => sendEvent(runId, 'product-complete', mapPaths(p)),
    });

    const csvRel = result.csvPath
      ? `/api/csv/${runId}/${path.basename(result.csvPath)}`
      : null;

    const products = (result.products || []).map(mapPaths).map(p => ({
      sku:        p.sku,
      imageCount: p.images.length,
      images:     p.images,
      aiData:     p.ki,
      index:      p.index,
      label:      p.label,
      thumbnail:  p.thumbnail,
      allImages:  p.allImages,
      measurementImages: p.measurementImages,
      ki:         p.ki,
      isReview:   p.isReview,
    }));

    const totalImages = products.reduce((s, p) => s + p.imageCount, 0);
    sendEvent(runId, 'done', {
      csvUrl: csvRel,
      stats:  result.stats,
      products,
      totalProducts: products.length,
      totalImages,
    });
  } catch (err) {
    sendEvent(runId, 'error', { msg: err.message });
  }
});

// ── POST /api/shopify/:runId/:productIdx ──────────────────────────────────
app.post('/api/shopify/:runId/:productIdx', express.json(), async (req, res) => {
  const { runId, productIdx } = req.params;
  const shop  = process.env.SHOPIFY_SHOP;
  const token = process.env.SHOPIFY_TOKEN;

  if (!shop || !token) {
    return res.status(500).json({ error: 'SHOPIFY_SHOP oder SHOPIFY_TOKEN fehlt in .env' });
  }

  const { product } = req.body;
  if (!product) return res.status(400).json({ error: 'product-Daten fehlen im Body' });

  const runDir = path.join(UPLOAD_DIR, runId);
  const imageFiles = (product.images || []).map(url => {
    const rel = url.replace(`/api/image/${runId}/`, '');
    return path.join(runDir, rel);
  }).filter(p => fs.existsSync(p));

  try {
    const result = await createShopifyDraft(product, imageFiles, shop, token);
    res.json({ ok: true, shopifyId: result.id, title: result.title, url: result.url, warnings: result.warnings || [] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── GET /api/csv/:runId/:file ─────────────────────────────────────────────
app.get('/api/csv/:runId/:file', (req, res) => {
  const filePath = path.join(UPLOAD_DIR, req.params.runId, '_logs', req.params.file);
  if (!fs.existsSync(filePath)) return res.status(404).send('Not found');
  res.download(filePath);
});

// Öffentliche, nicht-sensible Config für den Client (Branding/Locale + IndexedDB-Name).
// shopifyConnected ist nur ein Boolean — Shop/Token werden NIE an den Client gegeben.
app.get('/api/config/public', (req, res) => {
  res.json(publicConfig());
});

// Editierbare Settings speichern. Strikte Whitelist — nur unkritische Felder,
// keine Secrets (die liegen in .env), kein dbName (würde IndexedDB verwaisen).
app.post('/api/config', express.json(), async (req, res) => {
  const secHttp = await securityCheck({ phase: 'http', ip: req.ip });
  if (secHttp.block) return res.status(secHttp.status).json(secHttp.body);

  const b  = req.body || {};
  const nz = (v, max = 60) => (typeof v === 'string' && v.trim()) ? v.trim().slice(0, max) : undefined;
  const ov = {};

  if (nz(b.appName)     !== undefined) ov.appName     = nz(b.appName);
  if (nz(b.vendor)      !== undefined) ov.vendor      = nz(b.vendor);
  if (nz(b.productType) !== undefined) ov.productType = nz(b.productType);
  if (nz(b.currency, 8) !== undefined) ov.currency    = nz(b.currency, 8);
  if (['draft', 'active', 'archived'].includes(b.statusDefault)) ov.statusDefault = b.statusDefault;
  if (nz(b.countryOfOriginFallback) !== undefined) ov.countryOfOriginFallback = nz(b.countryOfOriginFallback);
  if (nz(b.locationName) !== undefined) ov.inventory = { locationName: nz(b.locationName) };

  const tags = {};
  if (nz(b.tagDiff, 40) !== undefined) tags.diff = nz(b.tagDiff, 40);
  if (nz(b.tagPlug, 40) !== undefined) tags.plug = nz(b.tagPlug, 40);
  if (Object.keys(tags).length) ov.tags = tags;

  const sku = {};
  if (typeof b.skuAutoGenerate === 'boolean') sku.autoGenerate = b.skuAutoGenerate;
  const start = parseInt(b.skuStart, 10);
  if (Number.isInteger(start) && start >= 1000 && start <= 99999999) sku.start = start;
  if (Object.keys(sku).length) ov.sku = sku;

  // Live-Config sofort aktualisieren …
  deepMerge(sellerConfig, ov);
  // … und persistieren (akkumuliert mit bestehenden Overrides).
  try {
    const merged = deepMerge(loadOverrides(), ov);
    fs.mkdirSync(path.dirname(OVERRIDES_FILE), { recursive: true });
    fs.writeFileSync(OVERRIDES_FILE, JSON.stringify(merged, null, 2), 'utf8');
  } catch (e) {
    return res.status(500).json({ error: 'Konnte Settings nicht speichern: ' + e.message });
  }

  res.json(publicConfig());
});

const PORT = process.env.PORT || 3737;
app.listen(PORT, () => {
  console.log(`${sellerConfig.appName} running at http://localhost:${PORT}`);
});
