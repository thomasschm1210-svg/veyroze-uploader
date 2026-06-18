import fs from 'fs';
import { sellerConfig } from '../config/seller.config.js';

const HEADERS = [
  'Handle',
  'Title',
  'Body (HTML)',
  'Vendor',
  'Product Category',
  'Type',
  'Tags',
  'Published',
  'Option1 Name',
  'Option1 Value',
  'Variant SKU',
  'Variant Grams',
  'Variant Price',
  'Variant Compare At Price',
  'Variant Inventory Qty',
  'Variant Inventory Policy',
  'Variant Fulfillment Service',
  'Variant Requires Shipping',
  'Image Src',
  'Image Position',
  'Image Alt Text',
  'Status',
];

function toHandle(title) {
  return title
    .toLowerCase()
    .replace(/[äöü]/g, c => ({ ä: 'ae', ö: 'oe', ü: 'ue' }[c]))
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

function csvCell(value) {
  const str = String(value ?? '');
  if (str.includes(',') || str.includes('"') || str.includes('\n'))
    return `"${str.replace(/"/g, '""')}"`;
  return str;
}

function buildRow(fields) {
  return HEADERS.map(h => csvCell(fields[h] ?? '')).join(',');
}

/**
 * Exports KI-analyzed products to Shopify-compatible CSV.
 * @param {Array<{ki, images, index}>} products  from pipeline Phase 4
 * @param {string} outputPath
 */
export function exportToCSV(products, outputPath) {
  const rows = [HEADERS.map(csvCell).join(',')];

  const published = sellerConfig.statusDefault === 'active' ? 'TRUE' : 'FALSE';

  for (const { ki, images, index } of products) {
    const title  = ki.titel_vorschlag || `Item ${index}`;
    const handle = toHandle(title);
    const sku    = ki.sku || '';
    const tags   = Array.isArray(ki.tags) ? ki.tags.join(', ') : (ki.tags || '');
    const size   = ki.size_corrected || ki.size_label || ki.groesse || '';
    const body   = `<p>${(ki.beschreibung || '').replace(/\n/g, '<br>')}</p>`;
    const grams  = Math.round((ki.shipping_weight_kg ?? sellerConfig.shipping.defaultWeightKg) * 1000);
    const price  = ki.suggested_price ?? ki.preis_eur ?? sellerConfig.defaultPrice;

    rows.push(buildRow({
      'Handle':                       handle,
      'Title':                        title,
      'Body (HTML)':                  body,
      'Vendor':                       sellerConfig.vendor,
      'Product Category':             sellerConfig.productCategory,
      'Type':                         ki.kategorie || ki.produkttyp || sellerConfig.productType,
      'Tags':                         tags,
      'Published':                    published,
      'Option1 Name':                 sellerConfig.optionName,
      'Option1 Value':                size || 'One Size',
      'Variant SKU':                  sku,
      'Variant Grams':                String(grams),
      'Variant Price':                price,
      'Variant Compare At Price':     '',
      'Variant Inventory Qty':        String(sellerConfig.inventory.qty),
      'Variant Inventory Policy':     sellerConfig.inventory.policy,
      'Variant Fulfillment Service':  sellerConfig.inventory.fulfillmentService,
      'Variant Requires Shipping':    sellerConfig.inventory.requiresShipping ? 'TRUE' : 'FALSE',
      'Image Src':                    images[0] || '',
      'Image Position':               '1',
      'Image Alt Text':               title,
      'Status':                       sellerConfig.statusDefault,
    }));

    images.slice(1).forEach((src, i) => {
      rows.push(buildRow({
        'Handle':         handle,
        'Image Src':      src,
        'Image Position': String(i + 2),
        'Image Alt Text': `${title} — image ${i + 2}`,
      }));
    });
  }

  fs.writeFileSync(outputPath, rows.join('\n'), 'utf8');
  return outputPath;
}
