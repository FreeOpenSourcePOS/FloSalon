# Stock, reports and phones

Step 4 of the [roadmap](../roadmap.md). Four parts: stock with its history, reports to download, a phone page for stylists, and the salon's name and words in RevFlo.

## 1. Stock

Only for products (`kind = 'retail'`) with `track_inventory`. One place. No batches, expiry dates or order forms to suppliers.

**One rule:** `products.stock_quantity` changes only through `moveStock()` in `main/services/stock.ts`, which writes one row to `stock_moves` in the same transaction. So the rows of a product always add up to its quantity.

| What happens | Reason | Where |
|---|---|---|
| Quantity on hand at the upgrade, or typed when a product is made or its tracking is switched on | `opening` | migration, `POST` and `PUT /products` |
| Sold; line or ticket cancelled; line restored | `sale`, `sale_undone`, `sale` | `takeStock`, `returnStock` in `order-totals.ts` |
| Refund with "Back to stock" | `refund` | `refunds.ts` |
| Purchase received; undone | `purchase`, `purchase_undone` | purchases |
| Count finished | `count` | counts |
| Used in the salon; damaged, lost or expired; put right by hand | `used`, `damaged`, `adjust` | "Change stock" |

`PUT /products/:id` no longer changes the quantity of a product that is already tracked: the form could be older than the last sale. Use "Change stock".

**Purchases.** Supplier (optional), date, invoice number, lines of product, quantity and cost for one. Saving adds the stock at once and sets the product's `cost` to the newest cost. Cost is what the salon paid for one, with any tax it cannot claim back; FloSalon does not work out tax claims on purchases. Undo takes the stock out again, and is refused when less than that is left; the cost of the product stays. A purchase is not an expense of the day close: enter cash paid to a supplier there.

**Counts.** One open count at a time, of all tracked products or one category. Each product counted keeps what was expected **at that moment**, so selling goes on during a count: finishing applies the difference, not the counted number. Two people can count at once: a number typed without having seen someone else's newer one is refused, and theirs is shown. Not counted means not changed. When a difference would leave less than nothing, finishing is refused and names the products to count again. Before finishing, the screen shows the differences and what they are worth at cost.

**Value** is quantity × current cost. It is a guide, not a figure for the accounts.

Permissions: `stock.view` owner, manager, accountant; `stock.manage` owner, manager.

### Data: schema 12, additions only

| Table | Columns |
|---|---|
| `suppliers` | id, name, phone, note, is_active, created_at, updated_at |
| `stock_purchases` | id, supplier_id?, invoice_number, date, note, total, status (`received`, `undone`), client_request_id unique, created_by, created_at, undone_by, undone_at |
| `stock_purchase_lines` | id, purchase_id, product_id, product_name, quantity > 0, unit_cost >= 0 |
| `stock_counts` | id, category_id?, status (`open`, `finished`, `cancelled`), note, created_by, created_at, finished_by, finished_at; one open at most (partial unique index) |
| `stock_count_lines` | count_id, product_id, product_name, expected, counted >= 0, counted_by, counted_at; key (count_id, product_id) |
| `stock_moves` | id, product_id, quantity (signed, not 0), balance, reason, unit_cost?, order_id?, refund_id?, purchase_id?, count_id?, note, business_date, at, created_by? |

The migration writes an `opening` row for every product whose quantity is not 0. Importing an older file clears these tables and writes the opening rows again. Quantities may have up to 3 decimals.

### API

| Route | Answer | Permission |
|---|---|---|
| GET `/stock` | `{ products: StockItem[], low, value }` | `stock.view` |
| GET `/stock/moves?product_id=&reason=&from=&to=` | `{ moves: StockMove[] }`, newest first, at most 5000 and says so with `more` | `stock.view` |
| POST `/stock/adjust` `{ product_id, change or quantity, reason, note }` | `{ product: StockItem }`, 201 | `stock.manage` |
| GET `/stock/suppliers`; POST; PUT `/:id` | `{ suppliers }`; `{ supplier }` | view; manage |
| GET `/stock/purchases?from=&to=&supplier_id=`, `/:id` | `{ purchases }`, `{ purchase }` with lines | `stock.view` |
| POST `/stock/purchases`; POST `/:id/undo` | `{ purchase }` | `stock.manage` |
| GET `/stock/counts`, `/:id`; POST `{ category_id, note }` | `{ counts }`, `{ count }` with lines | view; manage |
| PUT `/stock/counts/:id/lines/:productId` `{ counted or null }` | `{ line }` | `stock.manage` |
| POST `/stock/counts/:id/finish`, `/cancel` | `{ count }` | `stock.manage` |

New live topic `stock`, also published by whatever sells or refunds. Changes by hand, purchases undone and counts finished go to the activity log.

### Screen: `/stock`

Tabs **Stock**, **History**, **Purchases**, **Counts**. Stock: search, "Low stock only", quantity, low level, cost, value, and "Change stock" per row. Each list has "Download CSV". The product form links here and shows the quantity without letting it be typed once the product is tracked.

## 2. Reports

Page `/reports`, permission `reports.view`, beside the dashboard. Choose a report and a period (today, yesterday, this week, this month, last month, own dates), read it as a table with totals, and press **Download CSV**. The file is made in the browser from the rows on screen with `toCsv`, as the activity log does, so both always agree. Numbers are plain in the file, without currency signs; the currency is in the column title.

| Report | Rows | Source |
|---|---|---|
| Sales by day | day, bills, collected, refunded, net | `buildSalesDataset` |
| Payments | method, amount, count | same |
| Services and products | name, kind, quantity, net sales | same, all rows |
| Work by person | person, services, sales | `staffWork` |
| Bills and credit notes | every bill and credit note with tax | `salesRegister` (exists: `/reports/register`) |
| Tax | tax name and rate, taxable amount, tax, refunds taken off | from the same rows as the register, so they add up to it |
| Appointments | person: booked, done, cancelled, no-show | visit lines on the business day of the visit |
| Prepaid | as `/reports/prepaid` | exists |

No client list to download: names and phone numbers leave the salon too easily that way. Stock has its own downloads.

## 3. My day: stylists on their phone

Page `/my-day` inside the same app, made for 375 px and large thumbs, permission `appointments.use`. It shows only the signed-in person's own work, through the routes that already limit it (`ownVisit` in `visibility.ts`), with no prices.

- The day's visits in order of time, with arrows to other days. The one being served or next is on top, large.
- A visit: time, client, their services with minutes, notes, allergy or patch test warning, last formula. Tap for the details.
- One main button, by state: **Arrived**, **Start**, **Done**. They use the existing routes and show their refusals (patch test, somebody else in the chair).
- Free time between visits, leave and breaks as thin rows. My pay is one tap away.
- Updates itself when the front desk changes something. When the salon computer cannot be reached it says so and keeps the last list on the screen.

On a narrow screen somebody without `appointments.manage` starts here, without the side menu. On a desktop nothing changes. Settings, Network shows a QR code of the salon's address for phones, only while other devices are allowed.

It works on the salon's own network only. The connection is not encrypted (plain HTTP): keep guests on another Wi-Fi. HTTPS on the local network stays a task of its own.

Left out: booking, adding services, prices and checkout on the phone.

## 4. RevFlo

FloConnect does not tell RevFlo which product a store uses, so RevFlo calls every store a cafe. The encrypted report can say it without a change to FloConnect:

- **FloSalon** adds `store_type: 'salon'` to the `meta` of every live report. An extra field; the contract version stays 1.
- **RevFlo** keeps the last valid `store_type` (`cafe`, `retail`, `salon`) of each store, and uses it for the badge and the words. Until a report has arrived, and for an old FloCafe, it says "Store". A `store_type` from the server still wins.
- Texts that name FloCafe say "the POS" or "your POS"; "Add another restaurant" becomes "Add another store"; for a salon "Orders taken" is "Tickets". In all 24 languages.

RevFlo is its own repository and its own release.
