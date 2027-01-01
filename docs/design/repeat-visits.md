# Repeat visits: design

Written 2027-01-01. Covers roadmap step 2. Read against the code on `feat/repeat-visits`. Where this and [money.md](money.md) or [scheduler.md](scheduler.md) differ from the code, the code is right.

| Part | Contents |
| --- | --- |
| 1 | Client card: history, health, patch tests, colour formulas, merge, erase |
| 2 | One prepaid ledger for packages, membership sessions and vouchers |
| 3 to 5 | Packages, memberships, vouchers |
| 6, 7 | Tax, and money received against revenue earned |
| 8 to 11 | Schema 10, API, permissions and audit, edge cases |
| 12, 13 | Left out and not confirmed; work packages |

All of it works offline and in every country. Amounts are stored as REAL, as today, and worked out in whole minor units with `toMinorUnits` and `split()` (`services/commission.ts`), so currencies without decimals come out exact.

## 1. Client card

A full page, `/customers/card?id=…` (a query, because the desktop build is a static export). Opened from Clients, a calendar entry, a board card or a ticket.

```
‹ Clients   Priya Sharma · +91 98… · since Mar 2026          [Book] [New ticket] [⋯ Merge, Erase]
⚠ Allergy: PPD hair dye      Patch test (Colour): passed, valid to 12 Jun
┌ Visits │ Coming │ Health │ Formulas │ Holds ┐      ┌ Spent ₹18,400 ┐ ┌ Points 184 ┐
 12 Dec  Root colour · Asha · Chair 2 · ₹1,200      ┌ Holds ─────────────────────┐
         Formula: 6.3 + 20 vol, 35 min   [Copy]     │ Facial ×6: 4 left, to Mar  │
         Bought: shampoo 250 ml                     │ Gold member, ends 30 Jan   │
 10 Nov  Haircut · Dev · ₹400                       │ Voucher …7KQ2: ₹500 left   │
```

| Block | Contents | Who sees it |
| --- | --- | --- |
| Visits | Date, services, person, chair or room, formula, products bought, amount. 20 at a time | Stylist and assistant: only their own lines, no amounts |
| Coming | Future appointments | Same rule |
| Spending | Money paid less refunds, points, sessions and value used from prepaid | `records.view-all` |
| Holds | Packages, membership, vouchers bought or received, with balances and entries | `prepaid.view` |
| Health, patch tests | 1.1, 1.2 | `health.view`, and only for a client they can see (`canSeeCustomer`) |
| Formulas, notes | 1.3; the existing `customers.notes` | Anyone who can see the client |

### 1.1 Allergies and health notes

Health data sits in its own table, `client_health`, so that no `SELECT * FROM customers` (there are several) ever returns it.

| Rule | Detail |
| --- | --- |
| Fields | `allergies`, `health_notes`, both short text. Optional `guardian_name` for a child |
| Consent first | Nothing can be saved without the tick "The client agreed that we keep this". Date and who recorded it are stored |
| Withdraw | One button: clears both fields, formulas stay, patch tests are deleted, the withdrawal date stays |
| Old notes | `customers.notes` is not moved or scanned. The Health tab shows it beside the empty fields so the desk can copy |
| Where it shows | Booking form and walk-in form once a client is chosen; calendar entry (⚠ icon, text in the side panel); board card; POS and ticket panel; service slip (`ALLERGY: …`) |
| Where it never shows | Receipts, credit notes, WhatsApp text, day sheet, RevFlo, audit log values, support tickets |
| Export | The owner's JSON export and backups contain it. The export dialog says so |

Warnings never stop anything. `ownVisit()` lists its fields by name, so the alert must be added there on purpose.

### 1.2 Patch tests

| Rule | Detail |
| --- | --- |
| Which services | A service category can need a test: valid for N days (empty = none needed), and hours to wait before the service (default 48) |
| A record | Category, date and time tested, result `pending`, `passed` or `reaction`, note. `valid_until` is fixed when recorded. Needs health consent |
| Latest wins | The newest record of that category decides |
| While booking | Warning under the service: none, expired, too soon, pending or reaction, judged for the appointment's date |
| Before starting | `start` answers 409 `patch_test`. "Start anyway" takes a reason |
| After a reaction | The same, but a manager or owner must approve (`approve(…, {permission: 'health.override'})`) |
| Walk-in without a client card | "No client card, so no patch test can be checked". Same way on |
| Ticket without an appointment | Warning on the ticket only |

Suggested defaults (180 days, 48 hours) are **not confirmed**. The settings screen says to follow the maker's instructions.

### 1.3 Colour formulas

| Rule | Detail |
| --- | --- |
| A formula | Client, visit (optional), service name, date, person, free text up to 1,000 characters |
| Last one | Shown in the visit panel and board card of any visit in a category that had a formula |
| Copy | One click makes today's formula from the last one, ready to edit |
| Changes | Editable on the day it was written. Later, write a new one |

### 1.4 Merge two cards

Manager or owner. Search the other card, see both side by side, choose which to keep, confirm. There is no undo.

| Data | What happens |
| --- | --- |
| Tickets, bills, appointments, group payer, points entries, prepaid (holder, buyer, shared), formulas, patch tests | Move to the kept card. The points balance copy is worked out again |
| Name, phone, email, address, GSTIN | The kept card's; empty ones are filled from the other |
| Notes, allergies, health notes | Both texts, one after the other. Consent: the kept card's, else the other's |
| The other card | Deleted. Audit holds the two ids only |

Refused if either card is erased.

### 1.5 Erase a client on request

"Erase" replaces today's hard delete (`DELETE /api/customers/:id`), which leaves names in appointments. Bills stay.

| Data | After erasing |
| --- | --- |
| `customers` row | Kept, so links hold. Name "Erased client", contact, address, notes emptied, `erased_at` set, hidden from lists and search |
| Health, patch tests, formulas, points description | Deleted or emptied. The points balance goes to zero with an `adjust` entry |
| Appointments and their history | Name, phone, notes emptied, also inside `visit_events.data` |
| Names in `order_items.special_instructions` of group tickets | Emptied |
| Bill amounts, numbers, lines | Unchanged |
| Client with a GSTIN and a paid bill | Name and GSTIN are kept: they are part of a tax invoice. Refund documents are never changed |

Refused while there is an unpaid ticket or a coming appointment (close or cancel them first). With prepaid balance left, the owner ticks "cancel what is left" or refunds first. The dialog says that older backup files still hold the data. The 30-day refusal goes.

### 1.6 Photos

Left out. They need files beside the database, which backup, restore, export and erase do not handle today.

## 2. The prepaid ledger

One holding (`prepaid`) of kind `package`, `membership` or `voucher`; every change is a row of `prepaid_entries`, as with `loyalty_ledger`. **Balance = sum of the entries.** Nothing else stores a balance.

| Entry reason | Sessions or money | When |
| --- | --- | --- |
| `sold` | + | The sale bill is paid in full |
| `used` | − | Applied to a ticket (a hold until that ticket is paid) |
| `give_back` | + | Item or ticket cancelled, a refund to a voucher, or by hand after payment |
| `refund` | − | Unused part refunded |
| `cancel` | − | Closed without money back |
| `adjust` | ± | Correction by hand, reason required |
| `transfer` | ± | Lost voucher moved to a new code |

| Rule | Detail |
| --- | --- |
| Never below zero | Checked inside the transaction that writes |
| Terms are copied | Name, price, services, benefits and tax timing are stored on the holding. Editing a plan changes nothing already sold |
| Validity | Starts on the business date of payment. `ends_on` is the last usable day |
| Expired | Worked out from `ends_on`, not written. The balance is still there, so extending just works |
| Status | `pending` (on an unpaid ticket), `active`, `cancelled`, `replaced` |
| Value of a session | Fixed at sale: the net price split over sessions by list price. Each use takes `remaining value / remaining sessions`, the last takes the rest |
| Check | "Check balance" lists the entries, re-adds them and reports any use pointing at a cancelled item |
| Retry safety | `client_request_id` on hand-made entries, as for payments and refunds |

### 2.1 Selling and using on a ticket

A plan has a hidden catalogue row in `products` (`kind = 'retail'`, `sells = 'package' | 'membership' | 'voucher'`, no stock), so a sale is an ordinary ticket line with tax, discount, bill and receipt. `kind = 'retail'` keeps it out of the calendar. Product lists, the POS tiles and reports must skip or label rows with `sells`. One voucher row serves all vouchers; the value is typed at sale.

| Rule | Detail |
| --- | --- |
| Client | Packages and memberships need a client card. Vouchers do not |
| Sale lines | Quantity 1. They earn no commission and take no tips (commission is paid when the work is done) |
| Active | Only once the bill is paid in full |
| Same day | A package or membership sold and used on one ticket is allowed when taxed at sale. Entry values are filled in at payment |
| Using | The ticket shows "Facial: 4 left · Use". Never applied by itself. Quantity 2 takes 2 sessions |
| Who may | The holder or a named person (`prepaid_people`), who must be the ticket's client or, on a group ticket, one of the visit clients |
| Cancel item or ticket | `give_back` in the same transaction (`markItem`, `cancelTicket`). Restoring an item does not apply it again |

**Covered amount.** Using a session sets `order_items.prepaid_cover`. The line is reduced by it like a line discount in the tax engine, but it is not a discount: it is left out of discount limits, discount totals and the receipt's discount line (the receipt says "From package −1,000").

| Tax timing of the holding | Cover | Rest of the line |
| --- | --- | --- |
| `sale` (already taxed) | The whole line | Nothing is due |
| `use` | List price less the session value | Taxed now; paid at payment by a `prepaid_package` row that `payBill` writes itself |

Without a tax pack outside India, stored tax is kept as charged, so setting a cover must recompute that line the way `repriceItem` does. Cover is worked out on the line with add-ons; add-ons are included only if the plan says so (v1: never, they stay payable).

### 2.2 Commission, tips, points on covered work

| Item | Rule |
| --- | --- |
| Commission | Owner setting `commission_prepaid`: `paid_value` (default: session value without tax) or `list_price`. `writeCommission` adds this to the line's base |
| Fixed-amount rules | Unchanged, per quantity |
| Give back after payment | Negative commission entries, like `reverseCommission` |
| Tips and staff sales | Weights and `staffWork` use bill value plus session value |
| Points earned | On money paid at that bill, except voucher sale lines. Nothing on the covered part. Spending a voucher earns as money does |
| Points spent | Cannot buy a package, membership or voucher |

## 3. Packages

| Rule | Detail |
| --- | --- |
| Plan | Name, price, valid for N days or months (or no end), one or more groups: "6 sessions of any of [Facial, Clean-up]" |
| Who | One client, or shared with named client cards (added at sale or later) |
| Discount on the sale | Under the normal limits; session values follow the net price |
| Extend | Manager or owner: new end date and reason |
| Refund unused | Manager or owner. Shows the unused value; a fee may be kept. Makes a normal credit note on the sale bill (`createRefund`, quantity 0), writes `refund` for the money and `cancel` for the rest, closes the package |
| Cancel, no money | Owner, reason |
| Normal refund screen | Sale lines of prepaid are greyed: "Refund from the package". So the two can never disagree |

Screens: Settings › Packages and memberships (plan list and form); new page **Prepaid** (tabs Packages, Memberships, Vouchers, Renewals; search by client or code; row opens entries and actions).

## 4. Memberships

| Rule | Detail |
| --- | --- |
| Plan | Name, fee, period, any of: percent off services, percent off products, included sessions (as package groups) |
| One at a time | One active holding per client and plan. Renewal is a new sale; it starts the day after the old one ends, or today if that has passed. Nothing on it can be used before that day |
| Renewal | By hand. Renewals tab: ending in the next 14 days (setting) or ended in the last 30, with a "Message" button (wa.me). No card is ever charged |
| Unused sessions | Lapse with the period |
| Value of sessions | Fee split by list price, but never more than their list price. What is left of the fee is the membership itself, earned on the day of sale |
| Percent off | Added by itself to the client's ticket as a line discount, marked in `order_items.member_discount` |
| Cancel and refund | As packages: unused sessions value only; anything more is a normal amount typed by the owner |

| Combined with | Rule |
| --- | --- |
| A hand-given line discount | The larger of the two applies, not both |
| Bill discount | Applies after, on the reduced total, under the person's limit |
| Discount limit | The member part does not count and needs no reason or approval |
| Package or membership session | A covered line gets no percent off |
| Voucher, points | Ways of paying: they combine freely. Points never pay for something prepaid, and a voucher never pays for a voucher; a change to a bill that would leave them doing so is refused |
| Buying packages, vouchers, memberships | No member discount |
| Group ticket | The ticket client's membership only |

## 5. Gift vouchers

| Rule | Detail |
| --- | --- |
| Value | Any amount above zero. Sold at face value: a ticket with a voucher takes no bill discount, and the line takes no discount |
| Code | 12 random characters without 0, O, 1, I, shown `XXXX-XXXX-XXXX`. Lists show the last 4 to anyone below manager |
| People | Buyer (client, optional), receiver (client or name, optional). Whoever shows the code may spend it |
| Expiry | Optional; owner default in months, empty = none. The screen warns that some laws set a minimum |
| Spend | Payment method `prepaid_voucher`: type or scan the code, see the balance, take any part. No tip. Never more than the balance or what is due |
| Wrong payment | `correctPayment` gives it back, as it does for points. Money already refunded cannot be corrected away to points or a voucher |
| Months | N months end the day before the same date N months on; where that month is too short, on its last day |
| Refund of a service paid by voucher | Goes back to the same voucher only |
| Refund of the voucher | Unused value, manager or owner, as 3. A part-used voucher can be refunded for what is left |
| Lost | Manager or owner: find by buyer, receiver or sale bill; old code becomes `replaced`, new code gets the balance and the same end date |
| Print | 58 or 80 mm: salon, "Gift voucher", value, code, for, from, valid to, "Not exchangeable for cash" (editable). Reprint shows the balance and "Copy" |
| Send | wa.me link with the same words, through `whatsapp-share.ts` |

Payment method names are `prepaid_voucher` and `prepaid_package`, so they cannot clash with a salon's own method called "voucher". Everywhere that treats `wallet` specially (`payments.ts`, `refunds.ts`, `cash-day.ts`, printers, POS, orders, refund dialog) must treat these as "not money" too.

## 6. Tax

Timing is never chosen by country code. It comes from, in order: the owner's setting, the active tax pack (new optional field `prepaidTax`), the fallback below. It is stored on each holding at sale.

| Kind | Fallback | Why this is the safest start | An accountant must confirm |
| --- | --- | --- | --- |
| Package | Taxed when **sold** | India likely treats it as an advance ([taxation.md](../research/taxation.md) 1.4). Taxing early risks less than missing it | Advance or voucher; the rate when services differ |
| Membership fee | Taxed when **sold** | A service sold that day | Rate and service code |
| Membership sessions | With the fee | Part of the fee | Same |
| Voucher | Taxed when **used** | India: not a supply at sale. Australia face value and Canada the same ([taxation.md](../research/taxation.md) 1.4, 2.1) | UK single-purpose and other countries that tax at sale |
| Lapsed value | Nothing written | India: no GST on an unused voucher | Whether it is income, and any tax on a lapsed package |
| Refund of unused | Credit note, tax from the sale bill | Reuses `createRefund`, including India's 30 November rule | Refund voucher or credit note for advances |

| Setting | Choices | Limits |
| --- | --- | --- |
| `tax_when_package`, `tax_when_membership`, `tax_when_voucher` | Follow the pack (default), when sold, when used | Owner only, audited, affects new sales |
| Package "when used" | Only where the store's prices include tax | Otherwise the client would owe tax on top |
| Package "when sold" | All its services must share one tax category | The plan form refuses a mix: make two packages |
| Voucher "when sold" | Only where prices include tax | The sale line is taxed at the plan's category; using it sets `prepaid_cover`, spread with `shareDiscount` |
| Composition or unregistered | No tax either way | Existing modes decide |

The fallback for `in.json` is written into the pack (new pack version). Other bundled packs get no `prepaidTax` until checked; the settings screen shows "Not checked for your country".

A voucher taxed when used is sold as a line with no tax. It is not "exempt sales": the register and reports list it as **advance, not a supply**, outside taxable value.

## 7. Money received against revenue earned

| Figure | Meaning |
| --- | --- |
| Money received | Payment rows as today, without `prepaid_*` methods, without tips, less refunds |
| of which paid in advance | On bills with sale lines, each payment row (vouchers too) counts the lines' share on its day: round(line value × paid so far / bill total), less what was counted before. Less `refund` entries. For a membership only the value held for sessions counts; the rest of the fee is earned that day |
| Used from advances | `used` less `give_back` values, dated when the using bill is paid; a voucher payment on a bill with sale lines, on its own day |
| **Earned** | Received − paid in advance + used from advances |
| Held for clients | All unused value now, split into valid and past expiry. A "still owed" figure, not income |

| Where | Change |
| --- | --- |
| Day close | Under the methods: "Paid in advance today", "Used today", "Earned". `prepaid_*` rows are listed but not counted and not in `net` |
| Dashboard | Two tiles, Received and Earned, shown as two only once something prepaid exists |
| Reports | Same figures by day; "Held for clients" table with a list by client; register shows advance lines apart |
| Top services, staff sales | Include session value |
| RevFlo | `net_collected` stays "money received" (now without prepaid rows). New figures are in-app only |

Points stay as they are today (counted as a payment method), so old figures do not move. Stored day reports are never rewritten.

## 8. Schema 10

One migration, `services/schema-v10.ts`, run by `db.ts` in one transaction. Only additions; no table is rebuilt.

| Table | Columns |
| --- | --- |
| `client_health` | customer_id PK, allergies, health_notes, guardian_name, consent_at, consent_by, withdrawn_at, updated_at, updated_by |
| `patch_tests` | id, customer_id, category_id, tested_at, result (`pending`, `passed`, `reaction`), valid_until, note, recorded_by, created_at, updated_at |
| `colour_formulas` | id, customer_id, appointment_id, service_name, formula, staff_id, business_date, created_by, created_at, updated_at |
| `prepaid_plans` | id, kind (`package`, `membership`), product_id, name, price, valid_count, valid_unit (`day`, `month`), groups (JSON `[{service_ids, sessions}]`), services_percent, products_percent, is_active, created_at, updated_at |
| `prepaid` | id, kind, plan_id, code UNIQUE, customer_id, buyer_customer_id, receiver_name, name, terms (JSON), price, tax_at (`sale`, `use`), status (`pending`, `active`, `cancelled`, `replaced`), starts_on, ends_on, sale_order_item_id, sale_bill_id, replaced_by, created_by, created_at, updated_at, version |
| `prepaid_people` | prepaid_id, customer_id; PK both |
| `prepaid_entries` | id, prepaid_id, group_index, sessions INTEGER, amount, base (amount without tax), reason, bill_id, order_item_id, refund_id, business_date, at, created_by, note, client_request_id UNIQUE |

| Existing table | New columns |
| --- | --- |
| `products` | sells TEXT |
| `categories` | patch_test_valid_days INTEGER, patch_test_wait_hours INTEGER |
| `order_items` | prepaid_id TEXT, prepaid_group INTEGER, prepaid_cover REAL NOT NULL DEFAULT 0, member_discount REAL NOT NULL DEFAULT 0 |
| `customers` | erased_at TEXT |

Indexes: `patch_tests(customer_id, category_id, tested_at)`, `colour_formulas(customer_id, business_date)`, `prepaid(customer_id)`, `prepaid(buyer_customer_id)`, `prepaid(sale_order_item_id)`, `prepaid_entries(prepaid_id)`, `prepaid_entries(order_item_id)`, `prepaid_entries(business_date)`.

Settings (no schema): `tax_when_package`, `tax_when_membership`, `tax_when_voucher`, `commission_prepaid`, `voucher_valid_months`, `voucher_terms`, `renewal_reminder_days`.

| Old data | Behaviour |
| --- | --- |
| Upgrade | New columns are empty or 0; every existing total is unchanged |
| Older backup | Migrated forward by `initDatabase()`, as today |
| Older JSON export | Import empties all v10 tables first (their clients and bills are being replaced), like `MONEY_TABLES` today |
| New export into new | Add `prepaid_plans`, `prepaid`, `prepaid_people`, `prepaid_entries` to `IMPORT_ORDER` in that order |
| Older app, newer backup | Refused, as today |

## 9. API (under `/api`)

| Path | Use | Permission |
| --- | --- | --- |
| GET `/clients/:id/card`, `/clients/:id/visits?before=` | Card, trimmed by role | `customers.use` + visible client |
| GET `/clients/:id/alerts?service_ids=&date=` | Allergy and patch test warnings | `health.view` + visible |
| PUT `/clients/:id/health`, POST `…/health/withdraw` | Save with consent; withdraw | `health.edit` + visible |
| POST `/clients/:id/patch-tests`, PUT `/clients/patch-tests/:id` | Record; set result | `health.edit` |
| GET, POST `/clients/:id/formulas`; PUT `/clients/formulas/:id` | Formulas | `appointments.use` + visible |
| POST `/clients/merge` `{keep_id, merge_id}` | Merge | `clients.merge` |
| DELETE `/customers/:id` `{cancel_balances?}` | Erase (same path, new meaning) | `customers.delete` |
| POST `/appointments/:id/lines/:lineId/start` | Takes `patch_test: {reason, approval?}` | as today |
| GET, POST, PUT `/prepaid/plans` | Plans | read `orders.use`, write `catalog.manage` |
| GET `/prepaid?kind=&customer_id=&q=`, `/prepaid/:id`, `/prepaid/renewals` | Lists, entries | `prepaid.view` |
| POST `/prepaid/lookup` `{code}` | Voucher balance | `prepaid.use` |
| POST `/orders`, `/orders/:id/items` | Item takes `sale: {plan_id, value, receiver, people}` or `use: {prepaid_id, group}` | `orders.use` + `prepaid.use` |
| PUT, DELETE `/orders/:id/items/:itemId/prepaid` | Apply, take off | `prepaid.use` |
| POST `/bills/:id/payment` | Method `prepaid_voucher` with `code` | `bills.manage` |
| POST `/prepaid/:id/extend`, `/cancel`, `/reissue`, `/adjust`, `/give-back`, `/refund`, `/check` | Actions | `prepaid.adjust`; cancel `prepaid.cancel`; refund also `refunds.create` |
| POST `/prepaid/:id/people` | Share | `prepaid.use` |
| POST `/prepaid/:id/print`; GET `/prepaid/:id/share` | Voucher or balance slip; wa.me text | `printers.print` / `prepaid.use` |
| PUT `/prepaid/settings` | Tax timing, commission value | `prepaid.settings` |
| GET `/reports/prepaid` | Held for clients, by day | `reports.view` |

`/api/customers` keeps its other routes. `/api/tax/preview` takes the same item fields, so the POS shows cover and member discount before the ticket exists.

## 10. Permissions and audit

| Permission | Owner | Manager | Cashier | Stylist | Assistant | Accountant |
| --- | --- | --- | --- | --- | --- | --- |
| `health.view` | Y | Y | Y | own clients | own clients | – |
| `health.edit` | Y | Y | Y | own clients | – | – |
| `health.override` (after a reaction) | Y | Y | – | – | – | – |
| `clients.merge` | Y | Y | – | – | – | – |
| `prepaid.view` | Y | Y | Y | – | – | Y |
| `prepaid.use` | Y | Y | Y | – | – | – |
| `prepaid.adjust` | Y | Y | – | – | – | – |
| `prepaid.cancel`, `prepaid.settings` | Y | – | – | – | – | – |

A stylist with `orders.use` can add work to a ticket but cannot spend a client's balance.

| Audit action | Holds |
| --- | --- |
| `health.saved`, `health.withdrawn` | Client id only, never values |
| `patch_test.recorded`, `patch_test.skipped` | Category, reason, approver |
| `client.merged`, `client.erased` | Ids |
| `plan.saved` | Price and terms before and after |
| `prepaid.extended`, `.adjusted`, `.given_back`, `.cancelled`, `.refunded`, `.reissued`, `.checked` | Id, amount, reason |
| `prepaid.tax_changed` | Setting before and after |

Selling and using are not audited: the ledger and bill already record them.

## 11. Edge cases

| Case | Behaviour |
| --- | --- |
| Two desks use the last session | The second gets 409; balance is checked in the transaction |
| Sale ticket cancelled | Holding `cancelled`, no entries. Refused while a session from it is used on another ticket |
| Sale ticket part-paid | Holding stays `pending`; usable on that ticket only |
| Used on the day it expires, paid after | Fine: checked when applied |
| Expired | "Use" is hidden; manager or owner can extend |
| Service removed from catalogue, or price changed | Terms and session values on the holding still apply |
| Client picks a dearer service not in the group | Not covered. Sell it normally |
| Ticket client changed | Covers and member discounts are removed and entries given back |
| Line price changed after cover | Cover is recomputed by the rule for its tax timing |
| Bill total zero | Paid with no amount, as `payBill` already allows; commission is written |
| Refund of a partly covered ticket | Only the payable part is refundable; the session is given back separately |
| Part refund with voucher and cash | Voucher part to the voucher, the rest to money, as points work today |
| Rounding to whole units (India) | Voucher pays the exact rounded total; session values are not rounded to whole units |
| Yen, or a 3-for-10,000 package | 3,333, 3,334, 3,333 in some order; always adds up |
| Currency changed after sales | Not handled today for anything; warn if balances exist |
| Points earning with a covered line | Nothing earned on it |

## 12. Left out, and not confirmed

| Left out of the first version |
| --- |
| Photos, signatures and consent forms; health history over time |
| Automatic charging, online sale or online balance check, membership freeze, transfer of a package to another client |
| Unlimited-use memberships, discounts per category, tiered plans, paid-for-by-points vouchers |
| Commission for selling a package; topping up a voucher; several codes in one sale line |
| Automatic lapse or breakage income; importing balances from other software (use a zero-price sale and `adjust`) |
| QR or barcode printing on vouchers (a scanner can type the code if added later) |

| Not confirmed | Note |
| --- | --- |
| Every tax row in section 6 | Accountant, before release, per country sold in |
| Patch test validity and waiting time | Maker's instructions and insurer decide |
| Minimum voucher validity and refund rights by country | Not researched |
| Consent for health data, children, and what erasing must remove | [taxation.md](../research/taxation.md) 3; a lawyer per country |
| How other salon software handles these | [features.md](../research/features.md) shows it is common ([packages](https://www.mangomint.com/learn/help-articles/packages/), [gift cards](https://www.mangomint.com/learn/help-articles/giftcards/), linked there). Web search was not available for this design and these pages were not opened |

## 13. Work packages

P1 first. Then P2, P3, P4 together. Then P5, P6, P7 together. Files listed under one package are not touched by another in the same wave. Tests are `tests/*.test.cjs`.

**P1. Schema, types, permissions, stubs** (needs nothing)

| Files | Tests that prove it |
| --- | --- |
| `main/db.ts`, `services/schema-v10.ts`, `shared/client-types.ts`, `shared/prepaid-types.ts`, `shared/permissions.ts`, `routes/index.ts`, empty `routes/clients.ts` and `routes/prepaid.ts`, `routes/database.ts`, `routes/settings.ts` (new keys), `tax-packs/types.ts`, `services/tax-packs.ts`, `tax-packs/packs/in.json`, `frontend/src/lib/navigation.ts`, `components/layout/Sidebar.tsx`, empty `components/clients/ClientAlerts.tsx` and `components/prepaid/ClientHoldings.tsx`, `lib/i18n/loader.ts` and `languages.ts` so each area has its own files (`messages/clients/*.json`, `sell/*.json`, `prepaid/*.json`) | `repeat-migration`: v9 copy upgrades with every total unchanged. `permissions`: the table in 10. `backups`, `import`: old and new files restore |

**P2. Client services** (needs P1)

| Files | Tests |
| --- | --- |
| new `services/client-card.ts`, `client-health.ts`, `patch-tests.ts`, `formulas.ts`, `client-merge.ts`, `client-erase.ts`; `routes/clients.ts`, `routes/customers.ts`, `routes/categories.ts`, `routes/visits.ts`, `services/visits.ts`, `visit-read.ts`, `visibility.ts` | `client-health`: no save without consent; no leak through customers, orders, bills, audit; stylist sees own only. `patch-tests`: each state, start refused then allowed. `client-merge`, `client-erase`: every table in 1.4 and 1.5 |

**P3. Prepaid engine** (needs P1)

| Files | Tests |
| --- | --- |
| new `services/prepaid.ts`, `prepaid-plans.ts`, `prepaid-ticket.ts`; `routes/prepaid.ts`, `routes/orders.ts`, `routes/products.ts`, `services/order-totals.ts`, `orders.ts`, `payments.ts`, `refunds.ts`, `bill-hooks.ts`, `commission.ts`, `loyalty.ts` | `prepaid-ledger`: balance equals entries, never negative, yen split. `prepaid-tax`: both timings with pack, own, legacy, inclusive, exclusive. `prepaid-ticket`: sell, use, cancel, same day, shared. `member-discount`: table in 4. `voucher`: part pay, correct, refund, reissue. Existing `order-totals`, `refunds`, `payments`, `pay` stay green |

**P4. Money figures** (needs P1; its tests insert ledger rows directly)

| Files | Tests |
| --- | --- |
| `services/sales-dataset.ts`, `cash-day.ts`, `live-reports.ts`, `routes/reports.ts`, `shared/cash-day.ts`, `printers/day-report.ts` | `earned`: the identity in 7 for sale, use, refund, give back, voucher plus cash. `cash-day`, `reports`, `live-reports`: unchanged with no prepaid |

**P5. Client card and warnings on screen** (needs P2)

| Files | Tests |
| --- | --- |
| `app/(dashboard)/customers/**`, `components/clients/**`, `components/appointments/**`, `components/board/**`, `app/(dashboard)/products/**` (patch test rules in the category form), `messages/clients/*.json` | Frontend type check and build. By hand: warning in booking, calendar, board, card; stylist view |

**P6. Selling and using on screen** (needs P3)

| Files | Tests |
| --- | --- |
| `app/(dashboard)/pos/page.tsx`, `orders/page.tsx`, `settings/page.tsx`, new `components/settings/PrepaidPlansTab.tsx`, `components/tickets/**`, `components/pos/**`, `components/refunds/RefundDialog.tsx`, `messages/sell/*.json`. Places `<ClientAlerts>` on POS and ticket | Build. By hand: sell, use, part-pay by voucher, refund, in an inclusive and an exclusive store |

**P7. Prepaid page, printing, sharing, figures on screen** (needs P3 and P4)

| Files | Tests |
| --- | --- |
| new `app/(dashboard)/prepaid/`, `components/prepaid/**`, `app/(dashboard)/dashboard/page.tsx`, `app/(dashboard)/cash/**`, new `printers/voucher.ts`, `printers/receipt.ts`, `receipt-labels.json`, `credit-note.ts`, `slip.ts`, `lib/whatsapp-share.ts`, print and share routes in `routes/prepaid.ts`, `messages/prepaid/*.json` | `printers`: voucher at 58 and 80 mm, receipt lines for cover and voucher, allergy on slip. Build. By hand: renewal list, reprint |

`<ClientAlerts>` (P5) and `<ClientHoldings>` (P7) are stubs from P1, so P5, P6 and P7 can use them without editing each other's files. Release waits for the accountant's answers on section 6.
