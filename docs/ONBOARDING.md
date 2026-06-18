# Onboarding — Neuen Reseller anlegen

Die App ist eine konfigurierbare Standardversion. Alle shop-spezifischen Werte
(Vendor, Lager-Standort, Tags, HS-Codes, Versandgewicht, Titelschema, …) liegen
zentral in **`config/seller.config.js`**. Es gibt **keine** hartcodierten
Shop-Werte mehr im Code.

## In 3 Schritten

1. **Vorlage kopieren**

   ```bash
   cp config/seller.config.example.js config/seller.config.js
   ```

2. **Werte eintragen** in `config/seller.config.js` — z. B. `vendor`,
   `inventory.locationName` (muss exakt dem Lager-Namen in Shopify entsprechen),
   `tags`, `hsCode`, `shipping.weightTiers`, `title`. Jedes Feld ist in der
   Vorlage kommentiert.

3. **Geheimnisse setzen** in `.env` (nicht in die Config!):

   ```
   GEMINI_API_KEY=…
   SHOPIFY_SHOP=meinshop.myshopify.com
   SHOPIFY_TOKEN=…
   ```

Danach **Server starten**:

```bash
npm start
```

## Hinweise

- `config/seller.config.js` ist **gitignored** — jede Auslieferung behält ihre
  eigenen Werte. Eingecheckt wird nur `config/seller.config.example.js`.
- Die generierte CSV (`/api/csv/…`) entspricht dem offiziellen
  Shopify-Produkt-Import-Format und kann direkt unter **Produkte → Importieren**
  hochgeladen werden.
- API-Keys / Token gehören ausschließlich in `.env`, niemals in die Seller-Config.
