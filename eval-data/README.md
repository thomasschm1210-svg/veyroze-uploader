# Eval-Datensatz — Genauigkeit messen

Hier kommt der echte Test-Datensatz rein, gegen den `npm run eval` die KI-Genauigkeit misst.
Jeder gemessene Wert ist nur so ehrlich wie diese Ground-Truth-Dateien — also sorgfältig labeln.

## Aufbau

Ein Unterordner pro Produkt. In jedem Ordner:
- die Fotos des Produkts (`.jpg` / `.png` / `.webp`)
- genau eine `produkt.md` mit den Soll-Werten (Ground Truth)

```
eval-data/
  001_levis_511/
    IMG_001.jpg
    IMG_002.jpg
    IMG_003.jpg          (Etikett)
    IMG_004.jpg          (Lineal-Foto)
    produkt.md
  002_nike_hoodie/
    ...
```

## Format der produkt.md

Ein Header-Block zwischen `---`-Zeilen mit den Soll-Feldern, danach eine Zeile
pro Foto: `dateiname -> was-zeigt-das-bild`. Fotos, die NICHT ins Listing gehören
(Lineal, SKU-Tütchen, Pflegeetikett), bekommen `(nicht hochladen)`.

```
---
brand: Levi's
model: 511
size_w: 32
size_l: 34
country: Bangladesch
sku: 10234
waist_cm: 42
length_cm: 81
leg_opening_cm: 18
---
IMG_001 -> front
IMG_002 -> back
IMG_003 -> label
IMG_004 -> ruler (nicht hochladen)
```

Felder, die du nicht kennst/prüfen willst, einfach weglassen — sie werden dann
nicht gewertet. Dateinamen im Body OHNE Endung schreiben.

Gemessene Felder: brand, model, size_w, size_l, country, sku, length_cm,
waist_cm, leg_opening_cm (cm-Werte mit ±1 cm Toleranz).

## Ausführen

```
npm run eval
```

Gibt Genauigkeit pro Feld und pro Bild aus und speichert einen Snapshot unter
`test/results/eval-<timestamp>.json` — so sehen wir, ob Änderungen am Prompt die
Genauigkeit heben oder senken.
