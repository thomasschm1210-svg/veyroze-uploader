import fs   from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const COUNTER_FILE = path.join(__dirname, '../config/sku-counter.json');

// Reserviert `count` fortlaufende, rein numerische SKUs ab dem persistierten Stand
// (mind. `start`). Liest+schreibt die Zählerdatei einmal pro Aufruf — die Pipeline
// vergibt sequenziell, daher keine Race-Condition. SKUs bleiben 4-8-stellig.
export function reserveSkus(count, start = 10001) {
  let current = start;
  try {
    const raw = JSON.parse(fs.readFileSync(COUNTER_FILE, 'utf8'));
    if (Number.isInteger(raw.next)) current = Math.max(raw.next, start);
  } catch { /* Datei fehlt/kaputt → bei start beginnen */ }

  const skus = [];
  for (let i = 0; i < count; i++) skus.push(String(current + i));

  try {
    fs.writeFileSync(COUNTER_FILE, JSON.stringify({ next: current + count }, null, 2), 'utf8');
  } catch (e) {
    console.error('skuCounter: konnte Zähler nicht speichern:', e.message);
  }
  return skus;
}
