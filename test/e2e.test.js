/**
 * End-to-End Test v4 — volle Pipeline mit EXPLIZITER Gruppierung
 * (ein Array pro Produkt) statt KI-Trennbild-Erkennung.
 * Prüft: Dedup, Compressor, FileRouter, RunLogger, CSV-Export.
 */

import path    from 'path';
import fs      from 'fs';
import { fileURLToPath } from 'url';

import { generateTestImages, GROUND_TRUTH } from './generateTestImages.js';
import { runPipeline }    from '../src/pipeline.js';
import { initRegistry, resetRegistry } from '../src/deduplicator.js';
import { terminateOCR }   from '../src/ocr.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES  = path.join(__dirname, 'fixtures');
const RESULTS   = path.join(__dirname, 'results');

const G = '\x1b[32m', R = '\x1b[31m', Y = '\x1b[33m', C = '\x1b[36m';
const B = '\x1b[1m',  D = '\x1b[2m',  X = '\x1b[0m';

function h(t)    { console.log(`\n${B}${C}${t}${X}`); }
function ok(t)   { console.log(`  ${G}✓${X} ${t}`); }
function fail(t) { console.log(`  ${R}✗${X} ${t}`); }
function info(t) { console.log(`  ${D}${t}${X}`); }
function bar(n, total, w = 30) {
  const f = total > 0 ? Math.round((n / total) * w) : 0;
  return `[${G}${'█'.repeat(f)}${X}${'░'.repeat(w - f)}] ${n}/${total}`;
}

// Produktgruppen aus der Ground Truth: an jedem Separator-Marker eine neue Gruppe,
// Separator-Bilder selbst gehören keinem Produkt an (gibt es im neuen Modell nicht).
function expectedGroups() {
  const groups = []; let cur = [];
  for (const e of GROUND_TRUTH) {
    if (e.separator) { if (cur.length) { groups.push(cur); cur = []; } }
    else cur.push(e);
  }
  if (cur.length) groups.push(cur);
  return groups;
}

function groupPaths(dir) {
  return expectedGroups().map(g => g.map(e => path.join(dir, e.file)));
}

// ─── Tests ───────────────────────────────────────────────────────────────────

async function testFullPipeline() {
  h('TEST 1 — Volle Pipeline (Dedup · Compress · KI · CSV · Logs)');

  const runDir = path.join(RESULTS, 'pipeline_run');
  if (fs.existsSync(runDir)) fs.rmSync(runDir, { recursive: true });
  fs.mkdirSync(runDir, { recursive: true });

  // Nur die Produktbilder nach runDir kopieren (keine Trenner mehr)
  const groups = groupPaths(FIXTURES);
  for (const grp of groups) {
    for (const src of grp) fs.copyFileSync(src, path.join(runDir, path.basename(src)));
  }
  const runGroups = groups.map(g => g.map(p => path.join(runDir, path.basename(p))));

  resetRegistry(runDir);
  initRegistry(runDir);

  info(`Gruppen (Produkte): ${runGroups.length}`);
  const { csvPath, logPath, stats, products } = await runPipeline(runGroups, runDir, {});

  // ── A) Produktanzahl ──
  h('  A) Produktanzahl');
  const expectedCount = runGroups.length;
  const gotCount = products.length;
  const countOk = gotCount === expectedCount ? 1 : 0;
  countOk
    ? ok(`${gotCount} Produkte (erwartet ${expectedCount})`)
    : fail(`${gotCount} Produkte, erwartet ${expectedCount}`);

  // ── B) Ordnerstruktur ──
  h('  B) Ordnerstruktur');
  const checks = [
    ['_verarbeitet',  fs.existsSync(path.join(runDir, '_verarbeitet'))],
    ['_review',       fs.existsSync(path.join(runDir, '_review'))],
    ['_fehler',       fs.existsSync(path.join(runDir, '_fehler'))],
    ['_duplikate',    fs.existsSync(path.join(runDir, '_duplikate'))],
    ['_logs',         fs.existsSync(path.join(runDir, '_logs'))],
  ];
  let structOk = 0;
  checks.forEach(([name, exists]) => {
    exists ? (structOk++, ok(name + '/')) : fail(name + '/ fehlt');
  });

  // ── C) CSV-Export ──
  h('  C) CSV-Export');
  const csvExists = csvPath && fs.existsSync(csvPath);
  csvExists ? ok(`CSV vorhanden: ${path.basename(csvPath)}`) : fail('CSV fehlt');
  const csvOk = csvExists ? 1 : 0;

  // ── D) Log-Datei ──
  h('  D) Log-Datei');
  const logExists  = logPath && fs.existsSync(logPath);
  const logContent = logExists ? fs.readFileSync(logPath, 'utf8') : '';
  logExists ? ok(`Log vorhanden: ${path.basename(logPath)}`) : fail('Log fehlt');
  const logHasSummary = logContent.includes('ZUSAMMENFASSUNG');
  logHasSummary ? ok('Log enthält ZUSAMMENFASSUNG') : fail('ZUSAMMENFASSUNG fehlt im Log');
  const logOk = (logExists ? 1 : 0) + (logHasSummary ? 1 : 0);

  info(`Verarbeitet: ${stats.processed} · Review: ${stats.reviewItems} · Fehler: ${stats.errors}`);

  const totalSubs   = 1 + checks.length + 1 + 2;
  const correctSubs = countOk + structOk + csvOk + logOk;
  console.log(`\n  ${bar(correctSubs, totalSubs)}`);
  return { name: 'Volle Pipeline', correct: correctSubs, total: totalSubs };
}

async function testDeduplication() {
  h('TEST 2 — Duplikat-Erkennung in einer Produktgruppe');

  const dupDir = path.join(RESULTS, 'dup_test');
  if (fs.existsSync(dupDir)) fs.rmSync(dupDir, { recursive: true });
  fs.mkdirSync(dupDir, { recursive: true });

  // Eine Produktgruppe mit einem doppelten Bild
  const src = path.join(FIXTURES, '001_nike_airmax_front.jpg');
  const a = path.join(dupDir, '001_original.jpg');
  const b = path.join(dupDir, '002_duplikat.jpg');
  fs.copyFileSync(src, a);
  fs.copyFileSync(src, b);

  resetRegistry(dupDir);
  initRegistry(dupDir);

  const { stats } = await runPipeline([[a, b]], dupDir, {});
  const dupOk = stats.duplicates > 0 ? 1 : 0;
  dupOk ? ok(`Duplikat erkannt (${stats.duplicates})`) : fail('Kein Duplikat erkannt');

  console.log(`\n  ${bar(dupOk, 1)}`);
  return { name: 'Duplikat-Erkennung', correct: dupOk, total: 1 };
}

// ─── Finalauswertung ─────────────────────────────────────────────────────────

function report(results) {
  const line = '═'.repeat(54);
  console.log(`\n${B}${C}${line}${X}`);
  console.log(`${B}${C}  GESAMTERGEBNIS${X}`);
  console.log(`${B}${C}${line}${X}`);
  let gc = 0, gt = 0;
  for (const t of results) {
    const pct = Math.round((t.correct / t.total) * 100);
    const col = pct >= 80 ? G : pct >= 50 ? Y : R;
    const lbl = pct >= 80 ? 'BESTANDEN' : pct >= 50 ? 'TEILWEISE' : 'FEHLER';
    console.log(`  ${col}${lbl.padEnd(10)}${X} ${t.name.padEnd(22)} ${col}${pct}%${X}`);
    gc += t.correct; gt += t.total;
  }
  const overall = Math.round((gc / gt) * 100);
  const col = overall >= 80 ? G : overall >= 50 ? Y : R;
  console.log(`${B}${C}${line}${X}`);
  console.log(`  ${B}GESAMT                         ${col}${overall}%${X}`);
  console.log(`${B}${C}${line}${X}\n`);
  return overall;
}

// ─── Runner ──────────────────────────────────────────────────────────────────

async function run() {
  console.log(`\n${B}${C}╔══════════════════════════════════════════════╗${X}`);
  console.log(`${B}${C}║   END-TO-END TEST v4 (explizite Gruppierung) ║${X}`);
  console.log(`${B}${C}╚══════════════════════════════════════════════╝${X}`);

  h('SCHRITT 0 — Testbilder generieren');
  fs.mkdirSync(RESULTS, { recursive: true });
  await generateTestImages();
  ok(`${GROUND_TRUTH.length} Bilder → ${FIXTURES}`);

  const results = [];
  results.push(await testFullPipeline());
  results.push(await testDeduplication());
  const overall = report(results);

  await terminateOCR();
  if (overall < 80) process.exit(1);
}

run().catch(async err => {
  console.error(`\n${R}FEHLER:${X}`, err.message, '\n', err.stack);
  await terminateOCR();
  process.exit(1);
});
