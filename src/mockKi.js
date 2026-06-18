import path from 'path';

// Demo-Pool (kein API-Key nötig). Deckt mehrere Kleidungsarten ab, damit die
// generische UI auch ohne echte KI realistisch aussieht.
const POOL = [
  { category: 'Jeans',    brand: "Levi's",    color: 'Blue',  material: 'Denim',  size: 'W33/L32', price: 44.90, meas: [['Waist',42],['Inseam',81],['Leg opening',20]] },
  { category: 'Jeans',    brand: "Levi's",    color: 'Black', material: 'Denim',  size: 'W30/L32', price: 49.90, meas: [['Waist',40],['Inseam',80],['Leg opening',18]] },
  { category: 'Jacket',   brand: 'Redskins',  color: 'Black', material: 'Leather', size: 'M',      price: 129.90, meas: [['Chest',54],['Length',66],['Sleeve',64]] },
  { category: 'Jacket',   brand: 'Oakwood',   color: 'Brown', material: 'Leather', size: 'L',      price: 149.90, meas: [['Chest',57],['Length',70],['Sleeve',66]] },
  { category: 'Boots',    brand: 'Unbranded', color: 'Black', material: 'Leather', size: 'EU 42',  price: 89.90,  meas: [['Insole length',28]] },
  { category: 'Boots',    brand: 'Unbranded', color: 'Brown', material: 'Leather', size: 'EU 43',  price: 79.90,  meas: [['Insole length',29]] },
  { category: 'T-Shirt',  brand: 'Unbranded', color: 'White', material: 'Cotton', size: 'M',       price: 19.90,  meas: [['Chest',52],['Length',70]] },
  { category: 'Hoodie',   brand: 'Nike',      color: 'Grey',  material: 'Cotton', size: 'L',       price: 34.90,  meas: [['Chest',58],['Length',72],['Sleeve',62]] },
];

const CATEGORY_WEIGHT = { Jeans: 0.7, Jacket: 1.5, Boots: 1.1, 'T-Shirt': 0.2, Hoodie: 0.6 };

function typeHint(files) {
  const name = path.basename(files[0] || '').toLowerCase();
  if (/jean|denim/.test(name))                return 'Jeans';
  if (/jack|leder|leather|mantel/.test(name)) return 'Jacket';
  if (/boot|schuh|shoe|sneaker/.test(name))   return 'Boots';
  if (/shirt|tee|top/.test(name))             return 'T-Shirt';
  if (/hood|sweat/.test(name))                return 'Hoodie';
  return null;
}

function buildDescription({ brand, category, material, size, condition, measurements }) {
  const hasBrand = brand && !['unbranded', 'unknown'].includes(brand.toLowerCase());
  const lines = [`${hasBrand ? brand + ' ' : ''}${category}`.trim(), ''];
  if (size)     lines.push(`Size: ${size}`);
  if (material) lines.push(`Material: ${material}`);
  lines.push(`Condition: ${condition}/10`);
  if (measurements.length) {
    lines.push('', 'Measurements:');
    for (const m of measurements) lines.push(`  ${m.label}: ${m.value}${m.unit}`);
  }
  return lines.join('\n');
}

export async function mockKiAnalyze(imageFiles) {
  await new Promise(r => setTimeout(r, 150 + Math.random() * 300));

  const hint = typeHint(imageFiles);
  const pool = hint ? POOL.filter(p => p.category === hint) : POOL;
  const pick = (pool.length ? pool : POOL)[Math.floor(Math.random() * (pool.length ? pool.length : POOL.length))];

  const measurements = pick.meas.map(([label, value]) => ({ label, value, unit: 'cm' }));
  const condition = 9;
  const hasBrand = pick.brand && pick.brand.toLowerCase() !== 'unbranded';
  const titel_vorschlag = `${[hasBrand ? pick.brand : null, pick.color, pick.category].filter(Boolean).join(' ')} (${pick.size})`.trim();
  const beschreibung = buildDescription({ ...pick, condition, measurements });

  return {
    // Anzeige
    produkttyp:      pick.category,
    kategorie:       pick.category,
    marke:           pick.brand,
    farbe:           pick.color,
    material:        pick.material,
    groesse:         pick.size,
    modell:          null,
    stil:            null,
    zustand:         condition,
    titel_vorschlag,
    beschreibung,
    konfidenz:       'mittel',
    confidence:      'medium',
    collection:      null,

    // Listing-Felder
    brand:           pick.brand,
    category:        pick.category,
    color:           pick.color,
    size:            pick.size,
    size_label:      pick.size,
    size_corrected:  pick.size,
    condition,
    measurements,
    defects:         [],
    country_of_origin: null,
    sku:             null,
    taxable:         false,
    tags:            ['KI', 'diff'],
    collections:     [],
    shipping_weight_kg: CATEGORY_WEIGHT[pick.category] || 0.6,
    hs_code:         '6309000',
    is_new_with_tags: false,
    suggested_price: pick.price,
    preis_eur:       pick.price,
    measurement_images: [],
    _mock:           true,
  };
}
