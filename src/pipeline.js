import path from 'path';

import { log }                  from './logger.js';
import { Progress }             from './progress.js';
import { securityCheck }        from './security/index.js';
import { checkDuplicate, fileHashAsync, flushRegistry } from './deduplicator.js';
import { compressGroup }        from './compressor.js';
import { mockKiAnalyze, prepareKiImages, resetKiMetrics, getKiMetrics } from './ki.js';
import { exportToCSV }          from './csvExport.js';
import { FileRouter }           from './fileRouter.js';
import { RunLogger }            from './runLogger.js';
import { sellerConfig }          from '../config/seller.config.js';
import { reserveSkus }           from './skuCounter.js';

const KI_CONCURRENCY = 10;

async function withConcurrency(fns, limit) {
  const results = new Array(fns.length);
  let next = 0;
  async function worker() {
    while (next < fns.length) {
      const i = next++;
      results[i] = await fns[i]();
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, fns.length) }, worker));
  return results;
}

export async function runPipeline(allImages, baseDir, opts = {}) {
  const ProgressClass = opts.ProgressClass ?? Progress;
  const ts     = Date.now();
  const router = new FileRouter(baseDir);
  const logger = new RunLogger(router.logPath(ts));

  resetKiMetrics();
  const t0 = Date.now();

  // Die Eingabe ist bereits nach Produkten gruppiert (ein Array pro Produkt) —
  // die Gruppierung kommt aus dem UI bzw. der Ordnerstruktur, NICHT mehr aus einer
  // KI-Trennbild-Erkennung. Eine flache Liste = ein einzelnes Produkt.
  const inputGroups = Array.isArray(allImages[0]) ? allImages : [allImages];
  const groups = inputGroups.filter(g => Array.isArray(g) && g.length > 0);
  const flat   = groups.flat();
  logger.stats.totalImages = flat.length;
  logger.info(`Start: ${flat.length} Bild(er) in ${groups.length} Produktgruppe(n)`);

  const secUpload = await securityCheck({ phase: 'upload', imageFiles: flat.map(p => ({ path: p })) });
  if (secUpload.block) throw new Error(secUpload.body.error.message);

  // ── Produktgruppen übernehmen (keine KI mehr nötig) ─────────────────────────
  log.header(`Produktgruppen (${groups.length})`);
  log.success(`${groups.length} Produkt(e) aus Gruppierung übernommen`);

  // SKU kommt jetzt aus der KI-Analyse (Etikett) statt aus einem Trennbild.
  // bagImage entfällt — es gibt keine separate Tüten-Aufnahme mehr.
  const skuByGroupIndex = groups.map(() => null);
  const bagByGroupIndex = groups.map(() => null);

  if (groups.length === 0) {
    log.warn('Keine Produktgruppen übergeben');
    const stats = logger.finalize(null);
    return { csvPath: null, logPath: logger.path, stats, products: [] };
  }

  const tAfterSep = Date.now();

  // ── Phase 2: Duplikate herausfiltern ────────────────────────────────────────
  const flatForDedup = groups.flat();
  const dupTotal = flatForDedup.length;
  log.header(`PHASE 1 / 3  Duplikate prüfen (${dupTotal} Bilder)`);
  const prog1 = new ProgressClass(dupTotal, 'Duplikate');
  prog1.setPhase('Duplikate');
  const cleanGroups = [];
  const cleanSkus   = [];
  const cleanBags   = [];

  // Hashes parallel berechnen — sync I/O würde den Event-Loop pro Datei blockieren.
  const hashList = await Promise.all(flatForDedup.map(f => fileHashAsync(f).catch(() => null)));
  const hashByFile = new Map(flatForDedup.map((f, i) => [f, hashList[i]]));

  for (let gi = 0; gi < groups.length; gi++) {
    const clean = [];
    for (const f of groups[gi]) {
      const { isDuplicate, originalPath } = checkDuplicate(f, hashByFile.get(f));
      if (isDuplicate) {
        router.moveToDuplicate(f, originalPath);
        logger.duplicate(f, originalPath);
        log.warn(`  Duplikat übersprungen: ${path.basename(f)}`);
      } else {
        clean.push(f);
      }
      prog1.tick(path.basename(f));
    }
    if (clean.length > 0) {
      cleanGroups.push(clean);
      cleanSkus.push(skuByGroupIndex[gi]);
      cleanBags.push(bagByGroupIndex[gi]);
    }
  }
  flushRegistry();
  prog1.done();
  const tAfterDedup = Date.now();

  // ── Phase 3 + 4: Komprimieren → KI (Fließband, alle Produkte parallel) ──────
  log.header(`PHASE 2 / 3  Komprimieren & KI (${cleanGroups.length} Produkte)`);
  const prog2    = new ProgressClass(cleanGroups.length, 'Komprimieren');
  const prog3    = new ProgressClass(cleanGroups.length || 1, 'KI-Analyse');
  prog2.setPhase('Komprimieren');
  let totalSavedMB = 0;
  let kiPhaseSet   = false;

  const taskFns = cleanGroups.map((group, i) =>
    async () => {
      const sku        = cleanSkus[i];
      const bagImage   = cleanBags[i];
      const groupLabel = sku && !sku.startsWith('UNKNOWN_')
        ? `produkt-${sku}`
        : `produkt-${String(i + 1).padStart(3, '0')}`;

      if (!kiPhaseSet) { kiPhaseSet = true; prog3.setPhase('KI-Analyse'); }

      const secKi = await securityCheck({ phase: 'ki', ocrText: '' });
      if (secKi.block) {
        log.warn(`  KI übersprungen (Sicherheitsprüfung): ${groupLabel}`);
        prog2.tick('blockiert');
        prog3.tick(groupLabel);
        return null;
      }

      // Race-Fix: Die Kompression überschreibt die Bilder in-place. Darum erst die
      // KI-Bilddaten in den Speicher laden, DANACH Kompression und KI-Netzwerk-Call
      // parallel — sonst liest die KI eine halb-überschriebene Datei.
      const prepared = await prepareKiImages(group, bagImage);
      const [compRes, kiRes] = await Promise.allSettled([
        compressGroup(group),
        mockKiAnalyze(group, { folderName: opts.folderName || '', sku, bagImage, prepared }),
      ]);

      const compStats = compRes.status === 'fulfilled' ? compRes.value : { savedMB: '0' };
      totalSavedMB += parseFloat(compStats.savedMB);
      prog2.tick(`gespart: ${compStats.savedMB} MB`);

      if (kiRes.status === 'rejected') {
        const err = kiRes.reason;
        for (const f of group) {
          router.moveToError(f, err.message);
          logger.errorItem(f, err.message);
        }
        prog3.tick(`[FEHLER] ${groupLabel}`);
        return { __failed: true, error: err };
      }
      const ki = kiRes.value;

      const isReview = ki.confidence === 'low';
      const confPct  = { high: 90, medium: 60, low: 30 }[ki.confidence] ?? 0;
      const finalPaths = isReview
        ? router.moveToReview(group, groupLabel, confPct)
        : router.moveToProcessed(group, groupLabel);

      if (isReview) {
        logger.reviewItem(i + 1, confPct);
      } else {
        logger.product(i + 1, {
          brand: ki.marke, model: ki.modell, size: ki.groesse,
          category: ki.kategorie, color: ki.farbe,
          suggested_price: ki.preis_eur, _confidence: confPct,
        }, group, groupLabel);
      }

      const groupIdx = new Map(group.map((f, idx) => [f, idx]));
      const remap = paths => (paths || []).map(f => finalPaths[groupIdx.get(f)]).filter(Boolean);
      const productImages = ki.product_images?.length ? remap(ki.product_images) : finalPaths;
      prog3.tick(ki.titel_vorschlag);

      const product = {
        index: i + 1,
        label: groupLabel,
        sku,
        thumbnail: productImages[0] || null,
        images: productImages,
        allImages: finalPaths,
        measurementImages: remap(ki.measurement_images),
        ki,
        isReview,
      };
      opts.onProduct?.(product);
      return product;
    }
  );

  const allResults = await withConcurrency(taskFns, KI_CONCURRENCY);
  const failures   = allResults.filter(r => r && r.__failed);
  const products   = allResults.filter(r => r && !r.__failed);

  // Wenn ALLE Gruppen mit Quota-Fehler gescheitert sind, brechen wir mit klarer Message ab.
  // Sonst sieht der User nur "0 Produkte erkannt" und denkt es sei ein Bug.
  if (products.length === 0 && failures.length > 0) {
    const quotaFails = failures.filter(f => f.error?.isQuotaError || /Tageslimit|quota|429/i.test(f.error?.message || ''));
    if (quotaFails.length === failures.length) {
      throw new Error('Gemini-API Tageslimit erreicht (Free-Tier: 20 Requests/Tag pro Modell). Bitte später erneut versuchen oder Billing in Google AI Studio aktivieren.');
    }
  }
  prog2.done();
  prog3.done();
  const tAfterKi = Date.now();
  logger.stats.savedMB = totalSavedMB.toFixed(1);
  log.success(`Komprimierung: ${totalSavedMB.toFixed(1)} MB gespart`);

  // SKU-Auto-Vergabe: Produkte ohne von der KI gelesene SKU bekommen eine
  // fortlaufende, rein numerische SKU (config-gesteuert). Sequenziell vergeben,
  // damit der CSV-Export und die UI sie bekommen.
  if (sellerConfig.sku?.autoGenerate && products.length > 0) {
    const needing = products.filter(p => !(p.ki && p.ki.sku));
    if (needing.length > 0) {
      const skus = reserveSkus(needing.length, sellerConfig.sku.start);
      needing.forEach((p, i) => {
        p.sku = skus[i];
        if (p.ki) p.ki.sku = skus[i];
      });
      log.dim(`SKU: ${needing.length} automatisch vergeben (ab ${skus[0]})`);
    }
  }

  // ── Phase 4: CSV-Export ─────────────────────────────────────────────────────
  log.header('PHASE 3 / 3  CSV-Export');
  let csvPath = null;

  if (products.length > 0) {
    csvPath = router.csvPath(ts);
    exportToCSV(products, csvPath);
    log.success(`CSV: ${products.length} Produkte → ${path.basename(csvPath)}`);
    log.dim(`Pfad: ${csvPath}`);
  } else {
    log.warn('Keine CSV-fähigen Produkte (alle in Review oder Fehler)');
  }

  const stats = logger.finalize(csvPath);
  _printFinalSummary(products, stats, csvPath, router);

  const tEnd = Date.now();
  const phaseMs = {
    'Gruppierung':   tAfterSep   - t0,
    'Duplikate':     tAfterDedup - tAfterSep,
    'Kompr. + KI':   tAfterKi    - tAfterDedup,
    'CSV-Export':    tEnd        - tAfterKi,
  };
  const kiMetrics = getKiMetrics();
  _printProfile(phaseMs, kiMetrics, tEnd - t0);

  return { csvPath, logPath: logger.path, stats, products, profile: { phaseMs, totalMs: tEnd - t0, ki: kiMetrics } };
}

// Profil-Report: übersetzt "fühlt sich langsam an" in Sekunden. Wall-Time pro
// Phase (echte verstrichene Zeit) + Gemini-Call-Bilanz. Wichtig: ki.totalMs ist
// die SUMME über alle parallelen Calls und kann die Wall-Time übersteigen — eine
// große Lücke zwischen "Zeit in API (Summe)" und Phasen-Wall-Time bedeutet, dass
// Parallelität greift; viele Retries/429 zeigen, dass die Quota der Flaschenhals ist.
function _printProfile(phaseMs, ki, totalMs) {
  const C = '\x1b[36m', B = '\x1b[1m', Y = '\x1b[33m', G = '\x1b[32m', X = '\x1b[0m';
  const line = '─'.repeat(56);
  const s = ms => `${(ms / 1000).toFixed(1)}s`;

  console.log(`\n${B}${C}PROFIL — wo die Zeit hingeht${X}`);
  console.log(`${C}${line}${X}`);
  for (const [name, ms] of Object.entries(phaseMs)) {
    const pct = totalMs > 0 ? Math.round((ms / totalMs) * 100) : 0;
    console.log(`  ${name.padEnd(16)} ${s(ms).padStart(8)}  ${B}${String(pct).padStart(3)}%${X}`);
  }
  console.log(`${C}${line}${X}`);
  console.log(`  ${B}Gemini-Calls:${X} ${ki.calls}   ${B}Σ API-Zeit:${X} ${s(ki.totalMs)}   ${B}Retries:${X} ${ki.retries}`);
  if (ki.quota429 || ki.timeouts || ki.serverErr) {
    console.log(`  ${Y}429/Quota: ${ki.quota429}   Timeouts: ${ki.timeouts}   5xx: ${ki.serverErr}${X}`);
  }
  for (const [purpose, v] of Object.entries(ki.byPurpose)) {
    const flags = [v.quota429 && `${v.quota429}×429`, v.timeouts && `${v.timeouts}×TO`, v.serverErr && `${v.serverErr}×5xx`]
      .filter(Boolean).join(' ');
    const avg = v.calls > 0 ? `Ø ${Math.round(v.ms / v.calls)}ms` : '';
    console.log(`    ${purpose.padEnd(18)} ${String(v.calls).padStart(3)} calls  ${s(v.ms).padStart(8)}  ${avg.padStart(8)}  ${Y}${flags}${X}`);
  }
  console.log(`${C}${line}${X}\n`);
}

function _printFinalSummary(products, stats, csvPath, router) {
  const G = '\x1b[32m', Y = '\x1b[33m', R = '\x1b[31m', B = '\x1b[1m', C = '\x1b[36m', X = '\x1b[0m';
  const line = '═'.repeat(56);

  console.log(`\n${B}${C}${line}${X}`);
  console.log(`${B}${C}  ${sellerConfig.appName.toUpperCase()} UPLOADER v3 — ABSCHLUSS${X}`);
  console.log(`${B}${C}${line}${X}`);

  for (const p of products) {
    const ki    = p.ki || {};
    const title = [ki.marke, ki.modell, ki.groesse].filter(Boolean).join(' ') || p.label;
    const conf  = ki.confidence || '?';
    const color = conf === 'high' ? G : conf === 'medium' ? Y : R;
    const tag   = p.isReview ? `${Y}[REVIEW]${X}` : `${G}[OK]    ${X}`;
    console.log(`  ${tag} ${title.padEnd(32)} ${color}${conf}${X}  ${ki.preis_eur ?? '—'} ${sellerConfig.currency}`);
  }

  console.log(`${B}${C}${line}${X}`);
  console.log(`  ${B}Verarbeitet:${X}  ${G}${stats.processed}${X}`);
  console.log(`  ${B}Review:     ${X}  ${Y}${stats.reviewItems}${X}  → ${router.review}`);
  console.log(`  ${B}Fehler:     ${X}  ${R}${stats.errors}${X}  → ${router.fehler}`);
  console.log(`  ${B}Duplikate:  ${X}  ${stats.duplicates}  → ${router.duplikate}`);
  console.log(`  ${B}Gespart:    ${X}  ${stats.savedMB} MB durch Komprimierung`);
  if (csvPath) {
    console.log(`${B}${C}${line}${X}`);
    console.log(`  ${B}CSV:${X} ${G}${csvPath}${X}`);
    console.log(`  ${B}LOG:${X} ${router.logs}`);
    console.log(`\n  Shopify: Admin → Produkte → Importieren → CSV auswählen`);
  }
  console.log(`${B}${C}${line}${X}\n`);
}
