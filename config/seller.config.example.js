// VORLAGE — diese Datei nach seller.config.js kopieren und die Werte für den
// jeweiligen Reseller eintragen. Siehe docs/ONBOARDING.md.
//
//   cp config/seller.config.example.js config/seller.config.js
//
// Jeder Wert hier ersetzt einen früher hartcodierten Shop-Wert. Keine Geheimnisse
// (API-Keys/Token) hier ablegen — die gehören in .env.

export const sellerConfig = {
  appName:         'Mein Shop',        // erscheint in Logs / Konsolen-Bannern + Browser-Titel
  dbName:          'mein_shop_v2',     // Name der clientseitigen IndexedDB (nur [a-z0-9_])
  vendor:          'mein-shop',        // Shopify "Vendor" für alle Produkte
  currency:        'EUR',              // Anzeige-Währung in Logs
  language:        'de-DE',            // Locale für Datums-/Zeitformat in Logs
  productType:     'Jeans',            // Shopify "Type" / Produkt-Typ
  productCategory: 'Apparel & Accessories > Clothing > Pants', // Shopify "Product Category"
  optionName:      'Größe',            // Name der Variantenoption (Option1 Name)
  statusDefault:   'draft',            // 'draft' | 'active' | 'archived'
  defaultPrice:    '0.00',             // Fallback-Preis wenn keiner erkannt wurde

  sku: {
    autoGenerate: true,                // vergibt fortlaufende SKU, wenn die KI keine erkennt
    start:        10001,               // erste auto-vergebene SKU (rein numerisch, 4-8 Ziffern)
  },

  inventory: {
    locationName:       'Mein Lager',  // exakter Name des Lager-Standorts in Shopify
    policy:             'deny',         // 'deny' | 'continue'
    management:         'shopify',
    fulfillmentService: 'manual',
    requiresShipping:   true,
    qty:                1,              // Lagerbestand pro neuem Produkt
  },

  tags: {
    base:        ['KI'],               // Tags, die jedes Produkt bekommt
    diff:        'diff',               // Standard-Steuer-Tag
    plug:        'PLUG',               // Tag wenn Ordnername "plug" enthält (taxable)
    newWithTags: 'new with tags',      // Tag bei neuer Ware mit Etikett
    addSizeTag:  true,                 // W{size} als zusätzlichen Tag setzen
  },

  collections: {
    base:              ['Jeans'],      // Kollektionen, die jedes Produkt bekommt
    addSizeCollection: true,           // W{size} als zusätzliche Kollektion setzen
  },

  hsCode: {
    default:     '6309000',            // HS-Code gebrauchte Ware
    newWithTags: '6203420',            // HS-Code neue Ware mit Etikett
  },
  countryOfOriginFallback: 'Pakistan', // Herkunftsland wenn keins erkannt wurde

  shipping: {
    defaultWeightKg: 0.8,              // Gewicht wenn keine Größe erkannt wurde
    // Versandgewicht nach Bundweite (W). Erster Treffer mit sizeW <= maxW gewinnt.
    weightTiers: [
      { maxW: 29,       kg: 0.7 },
      { maxW: 35,       kg: 0.8 },
      { maxW: Infinity, kg: 0.9 },
    ],
  },

  // Titelschema. Platzhalter {w} und {l} im sizeFormat werden ersetzt.
  title: {
    brandFirst:     true,              // true: "Brand Fit Suffix"; false: "Fit Suffix Brand"
    includeFitWhen: ['bootcut'],       // Fit erscheint nur bei diesen Werten im Titel
    suffix:         'Jeans',           // fester Bestandteil hinter Marke/Fit
    sizeFormat:     '(W{w}/L{l})',     // Größenformat; {w}=Bundweite, {l}=Länge
  },
};

export default sellerConfig;
