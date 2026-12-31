# How FloSalon connects to phones and other screens

Written 2026-12-31 from the code and docs in five folders: FloSalon, FloCafe, FloConnect, RevFlo, FloAdmin.
No web search was done and nothing was run, so there are no web links. Statements about behaviour come from reading code.

## Short answer

| Question | Answer |
|---|---|
| Can a salon pair RevFlo today? | By the code, yes. Five reports work. The Staff screen does not. Some words say cafe. |
| Can staff use phones today? | A phone on the same Wi-Fi can open the whole POS over plain HTTP. It is not built for phones or locked down for them. |
| Start with which option? | Local network only. |
| First thing to fix | What a stylist sign-in can read, and open first-time setup on the network. |

## 1. How FloConnect works

### Parts

| Part | Where it runs | Job |
|---|---|---|
| POS connector | In FloSalon or FloCafe (`main/services/connect/`) | Dials out. Holds one WebSocket. Answers pairing and report requests. |
| Edge Worker | Cloudflare, default `connect.flo.best` | Routing, shape checks, rate limits, enrolment. |
| StoreRoom | One Cloudflare Durable Object per store | Holds the socket, phone tokens, pairing state, store profile. |
| D1 | Cloudflare | Small directory: stores and pairing codes. |
| RevFlo | Phone app | Asks over HTTPS. Decrypts and shows reports. |

Flo hosts the default server. Anyone can deploy their own (`FloConnect/README.md`, "Self-hosting"), and the owner can set a Server URL. FloAdmin is not in this path (`FloConnect/docs/design.md`).

### Steps

| Step | What happens |
|---|---|
| Enrol | Owner turns sharing on. POS calls `POST /v1/enroll` with `product: flosalon`. It gets a store credential, kept in OS secure storage. |
| Stay online | POS opens `wss://…/v1/pos/connect`, sends `hello` (app, version, store profile), then `ping` every 30 s. |
| Pair by QR | QR carries a one-time secret and a key-wrapping secret that the server never sees. |
| Pair by code | 8-character code, then a 6-digit number on both screens. Owner approves on the POS. |
| Report | Phone sends a view and dates. Server forwards `report.get`. POS builds the report, encrypts it, replies. |
| Revoke | POS deletes that phone's key. Server refuses its token. |

### Encryption and what travels

| Item | Can the server read it? |
|---|---|
| Report contents | No. AES-256-GCM with a key per phone. Bound to store, device, request id and query. |
| Query (view, dates, sort, limit) | Yes |
| Store name, currency, locale, time zone, day start | Yes |
| Device names, sizes, timing, error codes | Yes |
| Phone request bodies | Only pairing calls have bodies. There is no encrypted phone-to-POS data message. |

### Versions and limits

| Item | Value |
|---|---|
| Wire protocol | `proto` 1. Old peers are refused (HTTP 426 or close 4426). |
| Report contract | 1, basis `daily-sales-export` |
| Phones per store | 10 |
| Reports | 30 a minute per phone, 120 per store, 4 at once |
| Reply limit | 15 s, 1 MiB |
| Report data stored on server | None |
| Server push to phones | None. The phone asks over HTTPS. |

### FloSalon compared with FloCafe

`shared/connect-protocol.ts` is identical in both. `pairing.ts`, `crypto.ts`, `link.ts` and `settings.ts` also match.

| Area | FloSalon | FloCafe |
|---|---|---|
| Product and app name | `flosalon` | `flocafe` |
| Report views | dashboard, hourly, sales, items, payments | Same five in this checkout |
| Report rate limit on the POS itself | Yes (`connector.ts`, `limitReports`) | No |
| Audit log of pair, revoke, enable, server change | **No** | Yes (`service.ts`) |
| Demo mode guard | No demo checks | Yes |
| Database guard around report reads | No | `withDatabaseRequest` |
| Settings screen | `ConnectTab.tsx`, `ConnectPairingPrompt.tsx` | Has its own |
| Sales data | `services/sales-dataset.ts`, over bills, order items, payments | Its own daily sales export |

Sales data differences in FloSalon:

| Point | Detail |
|---|---|
| Refunds | Always 0. There is no refunds table. |
| Partly paid bills | Counted on no day until paid in full |
| Services and products | Mixed in one item list |
| Stylist | Not in any live report |
| Appointments | Not in any live report |

A comment in `shared/connect-protocol.ts` points to `docs/reference/connect-protocol.md`. That file is not in FloSalon.

## 2. RevFlo and salons

### What RevFlo shows

| Screen | Data | Salon paired today |
|---|---|---|
| Home | Net collected, bills, average, payments, tax, discounts, hourly chart, top 5 items | Works. Hour means the hour the bill was paid. |
| Hourly | 24 slots | Works |
| Sales | Daily line, 7 or 30 days or custom | Works |
| Items | Top 50 by revenue or quantity | Works. Services and products mixed. |
| Payments | Split by method | Works |
| Staff | Money collected by each staff member, orders taken | **Fails.** The card shows, then says "Update FloCafe on the POS to see staff sales." |
| Stores | Name, type badge, connection | Badge says **Cafe** |
| Pair, Settings | Pairing, language, store | Words name FloCafe |

The Staff failure: FloSalon rejects the unknown view with `bad_request`, and `RevFlo/www/js/pages/staff.js` reads that as an old POS.

### Product types

RevFlo knows `cafe`, `retail` and `salon` (`www/js/pages/stores.js`), and has a "Salon" label. It reads `store_type` from the server. FloConnect never sends it: the pairing bundle and summary have no such field (`FloConnect/shared/protocol.ts`, `StoreInfo`). With no value, RevFlo shows "Cafe".

FloConnect already accepts `flocafe`, `floretail` and `flosalon` (`src/worker.ts`) and stores the product per store. It does not return it.

### Words that look wrong for a salon

I found no "covers", "tables" or "kitchen" in RevFlo's English texts. The problems are these:

| Text (`www/js/i18n/messages/en.js`) | Problem |
|---|---|
| "Pair with FloCafe" | Wrong product |
| "Check FloCafe…", "Update FloCafe…", "Open FloCafe…" (several errors, `staff.updatePos`) | Wrong product |
| "+ Add another restaurant" | Say "store" |
| "Settings › Mobile App" (pair subtitle) | FloSalon's section is titled "FloConnect live reports" |
| "Explore sample data for a fictional cafe" | Demo is a cafe (`www/js/demo.js`) |
| "Orders taken" | A salon says tickets |

Other language files repeat these texts.

### Changes needed

| # | Change | Repository and files |
|---|---|---|
| A | Add a `staff` live report view | **FloSalon:** `main/services/live-reports.ts` (`LIVE_REPORT_VIEWS`, `runLiveReport`), `services/sales-dataset.ts`, `tests/live-reports.test.cjs` |
| B | Record who collected each payment (needed for A as RevFlo defines it; I found no such field) | **FloSalon:** `main/routes/bills.ts`, `main/db.ts` |
| C | Return the store's product in the pairing bundle and summary | **FloConnect:** `src/store-room.ts`, `shared/protocol.ts`, `docs/protocol.md`, `test/` |
| D | Use it as `store_type` | **RevFlo:** `www/js/api.js`, `www/js/pages/stores.js` |
| E | Product-neutral or per-product words; a salon demo is optional | **RevFlo:** `www/js/i18n/messages/*.js`, `www/js/pages/staff.js`, `stores.js`, `demo.js`, `README.md` |
| F | Show "work done by stylist" (not money collected), service and product split, appointments | **FloSalon** live report, then **RevFlo** `report-contract.js` and pages. New optional fields or views. |
| G | Audit pairing actions | **FloSalon:** `services/connect/service.ts` (needs an audit log) |

Notes:

| Topic | Detail |
|---|---|
| Staff payload | RevFlo checks it strictly (`report-contract.js`): totals `collected, refunded, net, bill_count`; rows `staff_id, name, collected, refunded, net, avg_ticket, bill_count, orders_taken, estimated, payment_breakdown`. |
| Old bills | Have no collector. Mark them `estimated`. |
| Two meanings | "Collected by" suits a cashier. Salon owners usually need "work done by". FloSalon already computes that in `/api/reports/staff-performance`. This is my judgement; confirm with salon owners. |
| Protocol version | C and D add fields only. Old peers ignore unknown fields, so `proto` stays 1. |
| Query keys | Only eight exist (`date, from, group_by, limit, range, sort_by, to, view`). A new filter such as `staff_id` changes all three crypto copies. |

**FloAdmin: no change is needed for phones.** It already allows `store_type` `salon` and app `flosalon`, and FloSalon sends `salon` with support tickets. Optional: give FloSalon its own group in `admin/telemetry.php` (now under "Other apps").

**Only in FloSalon:** A, B, G, and the FloSalon half of F. A alone fixes the Staff screen. C, D and E need the other repositories.

## 3. FloCafe's extra screens

| Screen | Served by | Sign-in or pairing | Kept live by | Network security |
|---|---|---|---|---|
| Kitchen display (KDS) | Own server, port 3002 (`main/kds-server.ts`), page `kds-standalone` | Email and password, or PIN. QR only carries the address. | WebSocket `/kds` | Permission check, origin check, client caps, token re-check, returns 404 when off |
| Waiter app | Own server, port 3003 (`main/server-app.ts`), page `server-standalone` | Email and password, or PIN. Permission `server-app.use`. | HTTP requests; I found no WebSocket or timer in the page | Allow-list of routes forwarded to the main API, rate limits, token revoke on logout, CSP |
| Customer display (order board) | Main server, page `customer-display` | Display token made in settings; hashed, revocable, at most 20. Passed in the URL fragment. | Polling | Token opens one read-only feed. Order numbers and statuses only. |
| KOT | Not a screen. A kitchen ticket print. | Print route needs sign-in | — | Rate limited |
| Table QR ordering | FloCafe's cloud gateway, not the local network | Token per table | — | Not reviewed here |
| Secure Network (HTTPS) | `main/security/lan-tls/` in front of the three local servers; page `trust` | Device installs a local certificate authority | — | TLS, Host header allow-list |

### What to reuse

| FloSalon screen | Reuse | Change for salon |
|---|---|---|
| Stylist phone view | Waiter app pattern: separate small page, separate port, route allow-list, token revoke | Own appointments and tickets only. `appointments` routes already limit a stylist to their own. |
| Service floor board | KDS WebSocket: first-message auth, admission caps, heartbeat | Columns by stylist: booked, arrived, in service, done. No "in service" appointment status exists yet. |
| Queue screen | Customer display: display token, read-only feed, polling | First name or ticket number, stylist, waiting or ready. No phone, price or service notes. |
| Customer display at the counter | Same token and feed pattern | FloCafe's is an order board, not a bill mirror. A bill view is new work. |
| All | `secure-network` and `https-front` | Copy with their tests |

Do not copy: station and category routing, and the public list of staff names used for PIN sign-in (`/api/auth/pin-users`). Show that list only to paired devices.

### What FloSalon has now

| Fact | Source |
|---|---|
| API and full interface listen on all network interfaces, plain HTTP | `main/server.ts` |
| Advertises mDNS host `flosaloon` (spelled with two o's) | `main/index.ts`, `startMdns` |
| Sign-in is email or phone plus password. No PIN. Token lasts 24 h. | `main/routes/auth.ts`, `middleware/auth.ts` |
| No WebSocket server, no device pairing for local screens | `main/` |
| Appointments have a day view and stylist limits | `main/routes/appointments.ts` |

## 4. Staff phones: two options

| | A. Local network only | B. Through FloConnect, from anywhere |
|---|---|---|
| Path | Phone → salon computer over Wi-Fi | Phone → Cloudflare → salon computer |
| Internet down | Works | Stops. The POS itself keeps working. |
| Salon computer off | Stops | Stops |
| Away from salon | No | Yes |
| Phone app | Browser page | RevFlo changes or a new staff app |
| Per-person sign-in | Exists today | New. A paired phone sees the whole store; there are no staff identities. |
| Writes (mark arrived, done) | Existing API | New message types, encrypted both ways, replay protection |
| Live updates | WebSocket | Polling, within 30 requests a minute per phone |
| Cost per use | None | Cloudflare requests |
| Phone limit | Your choice | 10 per store |
| Who can attack it | People on the salon network | Also anyone on the internet who gets a token, plus a new write path into the till |
| Encryption | Plain HTTP unless HTTPS is added | HTTPS, and end to end |
| Repositories | FloSalon | FloSalon, FloConnect, RevFlo |
| Work | Medium, plus medium for HTTPS | Large |

**Recommendation: start with A.** It works without internet, stays in one repository and uses the sign-in and permissions already there. Keep FloConnect for the owner's read-only reports. Look at B later if stylists ask for their schedule at home; make that read-only first.

Limits of A: guest Wi-Fi must be kept separate from the staff phones' network, and some routers block devices from reaching each other. I have not tested either.

## 5. Security risks

| # | Risk | Evidence | What to do |
|---|---|---|---|
| R1 | A stylist sign-in can list all orders with full customer records and bills, the customer list and the settings | `routes/orders.ts`, `customers.ts`, `bills.ts`, `settings.ts` have no role limit on reads | Limit reads by role, or give phones their own small API |
| R2 | Before setup, anyone on the network can create the owner account | `POST /api/auth/setup/initialize` is public, with no address check | Allow only from this computer |
| R3 | Passwords and tokens cross Wi-Fi unencrypted | Plain HTTP | HTTPS before stylists use phones daily |
| R4 | The whole POS is reachable from the network even if the salon never wants phones | Listens on `0.0.0.0` | Local only by default; an owner switch for phones |
| R5 | A lost phone stays signed in up to 24 h; logout does not cancel the token | `routes/auth.ts` `/logout` | Revocable device sessions. Today: change the password or deactivate the user. |
| R6 | No Host header check or CSP | `main/server.ts` | Copy FloCafe's checks |
| R7 | Any web page served from a private address or `.local` name may call the API | `isAllowedOrigin` | Narrow to FloSalon's own origins |
| R8 | A queue screen shows customer data to the room | New feature | Send the minimum; owner chooses what shows |
| R9 | Pairing and revoking leave no record | No audit in `connect/service.ts` | Add an audit log |
| R10 | A paired RevFlo phone sees all store takings | By design | Say so on the pairing screen; pair owner and manager phones only |

## Work list, in order

Small: days or less. Medium: one to two weeks. Large: more. These are rough judgements, not estimates from a trial.

| # | Item | Size | Repository |
|---|---|---|---|
| 1 | First-time setup only from this computer (R2) | Small | FloSalon |
| 2 | Role limits on reads, with tests (R1) | Medium | FloSalon |
| 3 | Network access off by default, owner switch; Host and origin checks, CSP (R4, R6, R7) | Medium | FloSalon |
| 4 | Fix the `flosaloon` mDNS host name (also in the startup dialog; leave database file names) | Small | FloSalon |
| 5 | Return the product from FloConnect (C) | Small | FloConnect |
| 6 | Read it in RevFlo; neutral product words (D, E) | Medium | RevFlo |
| 7 | Record payment collector; add `staff` view (B, A) | Medium | FloSalon |
| 8 | Device pairing and revocable sessions for local screens (R5) | Medium | FloSalon |
| 9 | HTTPS on the local network, from FloCafe's `lan-tls` (R3) | Medium | FloSalon |
| 10 | Stylist phone view: my day, arrived, done | Medium | FloSalon |
| 11 | "In service" status and live service floor board | Medium | FloSalon |
| 12 | Queue screen with display token | Small to medium | FloSalon |
| 13 | Customer display for the bill | Medium | FloSalon |
| 14 | Audit log for pairing (G, R9) | Small to medium | FloSalon |
| 15 | Work by stylist, service and product split, appointments in RevFlo (F) | Large | FloSalon, RevFlo |
| 16 | Staff access from anywhere (option B) | Large | FloSalon, FloConnect, RevFlo |

Items 5 to 7 can run alongside 1 to 4. Items 8 and 9 should come before 10.

## Not confirmed

| Point | Why |
|---|---|
| A real FloSalon pairing with RevFlo | Nothing was run |
| Which FloConnect version is deployed at `connect.flo.best` | Only the repository was read |
| Which RevFlo version is in the stores | Only the repository was read |
| Whether another FloCafe branch already has the `staff` view | Not in this checkout |
| Phone browser limits on plain HTTP pages (camera, install to home screen) | Not checked; no web search |
