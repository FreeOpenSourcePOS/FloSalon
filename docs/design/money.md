# Money and trust: design

Written 2026-12-31. Covers roadmap step 1b. Assumes scheduler packages 5 to 7 are merged first: they change `orders.ts`, `order-totals.ts` and `appointments.ts`. **Read the merged code before building.**

Web facts come from search summaries of the linked pages; no page was opened in full and no product was tried. Everything without a link is our design decision. Tax points need an accountant ([taxation.md](../research/taxation.md)).

## 0. Ground rules

| Topic | Rule |
|---|---|
| Money | Stored as `REAL` like elsewhere. Rounded half up to the currency's digits when written; summed in whole minor units (`toMinorUnits`). Yen and other currencies without decimals have 0 digits, so nothing special |
| Splitting an amount | Proportional, each part rounded, **the last part takes what is left**. Parts always add up |
| History | A paid bill is never edited or deleted. Corrections are new rows (refund, payment correction, points or commission adjustment) |
| Dates | Every money row stores `at` (UTC) and `business_date` |
| Offline, countries | Everything local. No country logic outside tax titles and the India credit note deadline |
| Line money | One function, `services/line-money.ts`, used by refunds, points and commission: per order line `net` (what the client pays, after line and bill discounts), `tax`, `base = net - tax`. With a tax snapshot: `taxableBase` and `taxAmount`. Without one: gross minus its share of the bill discount, plus tax added on top |
| Bill paid | One hook inside `completeOrder` earns points and writes commission, in the same transaction. Both payment paths already call it |
| Repeat requests | Payments, refunds, cash movements and payouts take `client_request_id` |

Faults in today's code that this step fixes:

| Fault | Where | Fixed in |
|---|---|---|
| `/api/orders`, `/api/order-items` and customer creation check no permission | `routes/index.ts` | M1 |
| Add-on prices are read from the request, so any sign-in can set them | `order-totals.ts` `addonsPerUnit` | M3 (read from `addons`) |
| A paid, completed ticket can be set back to `in-service` | `routes/orders.ts` status route | M2 |
| Points are spent but never earned | `routes/bills.ts` | M4 |

## 1. Payments (the base for the rest)

Today payments live only in a JSON list on the bill. Day close, refunds and tips need one row each.

| Rule | Detail |
|---|---|
| New table `payments` | One row per money movement with a client: payment, tip, refund (negative), correction (a negative and a positive row) |
| `bills.payment_details` | Still written for receipts. Reports read `payments` |
| Cash overpaid | Bill first, then the entered tip, the rest is change |
| Wrong method chosen | "Correct method" (owner, manager, reason): two rows, bill untouched. Not for points |
| Wrong payment on a part-paid bill | Same action with "remove": one negative row, `paid_amount` goes down. Never on a paid bill: use a refund |

## 2. Loyalty points

Fresha expires unused points after 12 months by default ([help][fr-loy]). FloCafe earns a percent of each item once per bill; we keep "once per bill" and drop per-item rates.

| Rule | Detail |
|---|---|
| Unit | Whole points. Setting `loyalty_points_per_rs` = points per 1 unit of currency; `loyalty_redeem_value` = money per point |
| Defaults | Today 1 and 0.25, which gives back 25%. For stores that never saved them: 0.01 and 1 (1%). Settings shows "1,000 spent earns 10 points, worth 10 (1%)" |
| Earn when | Bill becomes paid, has a client, loyalty is on |
| Earn on | Bill total minus the part paid with points. Tips excluded. Round down |
| Spend | As payment method `wallet`, at most `floor(balance x value)`. Points used = amount / value, rounded up. Allowed while a balance exists, even if earning is off |
| Expiry | Each earning expires after `loyalty_expiry_days` (0 = never). Spending uses the oldest first |
| Expiry entries | Worked out from the entries (oldest first) and written as `expire` rows when a balance is read or spent |
| Refund | Take back earned points in proportion to the amount refunded (running total rounded down, last refund takes the rest). Points spent on the bill come back in proportion to the amount refunded to points, with a fresh expiry |
| Balance | `SUM(points)` of the client's entries. `customers.loyalty_points` is a copy, updated with every entry. A test and "Check points" compare them and rewrite the copy, with an audit entry |
| Negative | If taken-back points were already spent, the balance shows below zero; nothing can be spent until it is positive |
| Manual change | Owner or manager, reason required (`adjust`) |

Screens: client card shows balance, next expiry and the entry list (date, bill, +/- points). Payment panel shows "Points 120 (worth 120)" and after payment "Earned 10".

Edge cases: no client, no points. Zero total earns 0. Client deleted: entries stay, unlinked from any screen. Left out: tiers, birthday bonus, per-service rates, points on a client added after payment.

## 3. Day opening and closing

Phorest shows expected against counted, green or red, and carries the float to the next day ([help][ph-cash]). FloCafe has float, pay in and out, and one numbered close per day; we add reopening.

| Rule | Detail |
|---|---|
| Drawer | One, `main`, for this FloSalon computer; other devices taking cash use the same drawer. The column allows more later |
| A day | Opened with a counted float, closed with a count. At most one open per drawer. `business_date` is that of opening; it may run past midnight. Open over 24 hours: warning |
| Selling | Never blocked. A payment with no open day is picked up by the next opening if it is newer than the last close, or (first ever opening) from today |
| Float | Suggested from "left in drawer" at last close |
| Cash in / out | Amount and note. "Out" covers moving cash to the safe or bank |
| Expense | Category, amount, note, paid by cash from drawer or other method. Only drawer cash changes the count. Categories: Supplies, Rent, Utilities, Salary or advance, Cleaning, Refreshments, Other; the owner adds more |
| Wrong entry | Void with reason while the day is open. Never deleted |
| Expected cash | float + cash payments + cash tips - cash refunds + in - out - drawer expenses - tips paid from drawer |
| Expected other methods | payments + tips - refunds, per method (card, UPI, others). Points are listed, not counted |
| Count | Cash required (optional note-and-coin helper). Other methods: type the terminal total or leave "not checked" |
| Difference | Shown only after the count is typed. Any non-zero difference needs a reason |
| Close | Stores the report as revision 1; shows "Cash to remove" = counted - left in drawer |
| Reopen | Owner or manager, reason, only the latest closed day and no other open. Closing again stores revision 2; earlier ones stay readable |

```
Cash                                   Day 31 Dec · open since 09:02 by Asha
[Cash in] [Cash out] [Expense] [Pay tips]                        [Close day]
Method   Expected   Counted   Difference
Cash        8,450   [ 8,400]        -50   Reason [ change given short     ]
Card        3,200   [ 3,200]          0
UPI         5,100   not checked
Left in drawer [ 2,000]   Remove 6,400
Today: entries list · expenses · refunds · discounts given
Past days: date | closed by | difference | [View] [Print]
```

Report (screen, A4 browser print, receipt printer): salon, date, day number and revision, opened and closed by and when, float, bills count, gross, discounts, tax, refunds, net, tips per person, per method expected / counted / difference / reason, every cash entry and expense.

Edge cases: two desks pressing Close (version check, second gets 409). Refund of an old day's bill counts on today. A payment correction after close changes live reports, not the stored report. Left out: several drawers, shift handover, denomination tracking, expense attachments, unpaid supplier bills.

## 4. Refunds and credit notes

Fresha leaves the original sale unchanged and refunds items or an amount ([help][fr-ref]).

| Rule | Detail |
|---|---|
| Which bills | Paid bills only. A part-paid bill uses section 1 |
| Who | Owner, manager. Front desk may start it; a manager enters their PIN |
| What | Whole bill, chosen lines and quantities, or a smaller amount on a line. Never more than what is left |
| Reason | Required: Not satisfied, Wrong entry, Product returned, Double charge, Other (note required) |
| Money back | By the methods that paid, each at most what it paid minus earlier refunds. Points return as points. Another method (card paid, cash back): owner only |
| Stock | Per product line "Back to stock", off by default. Services never |
| Amounts | Line net and tax in proportion to quantity or amount. Total rounded like the bill (whole rupee where the bill was); the refund that empties the bill = total minus earlier refunds, so round-off balances |
| Tax | Reversed from the stored line snapshot, never today's rate or pack |
| Effects | Points (section 2), commission (section 6). Tips stay unless the owner ticks "Return tip" and it is not yet paid out |
| Undo | A credit note cannot be edited or deleted. A wrong refund is fixed by a new sale |

**Documents by country**

| Store | Title | Tax on it |
|---|---|---|
| Bill carried tax | Credit note | Components reversed |
| No tax on the bill | Refund receipt | None |
| India composition | Credit note, with the composition wording | None (**confirm**) |

All show: own number, date, original bill number and date, seller name, address, GSTIN or tax number, client name and GSTIN if any, lines, taxable value, tax by component, total, reason.

**India.** Rule 53(1A) asks for a consecutive number of at most 16 characters, unique in a financial year ([CBIC][r53]). Series `CN-YYMMDD-0001` (14 characters, like bills; used in all countries). The note belongs to the GST period of its date. The reporting limit is 30 November after the bill's financial year ([taxation.md](../research/taxation.md) 1.5): after it, the refund is allowed, the screen warns, and the note is saved with `tax_adjustable = 0`, so tax reports keep the original tax. Not confirmed: that a daily restart of the series is acceptable, and the treatment after the limit.

```
Refund bill INV-261230-0007            Client Priya · paid Card 1,500
[x] Haircut          1 of 1   600.00
[ ] Shampoo          0 of 2     0.00   [ ] Back to stock
[x] Colour           amount [ 300.00 ] of 900.00
Back by:  Card [900]  Cash [0]        Reason [Not satisfied v]
                                                  [Refund 900] (manager PIN)
```

**Reports.** Refunds count on their own date, not the bill's. `refunds_issued` = money paid out; net = collected - refunds; tax total and item sales subtract the reversed values; method totals are net. A day can be negative. Tips are in none of these.

Edge cases: two refunds at once (remaining is checked inside the transaction). Product deleted: stock return skipped with a note. No client: points skipped. Old bill without per-line tax snapshot: split by the line money function. Restoring an older backup can reuse a note number: warn on restore. Left out: exchange in one step, refund as store credit, refunds of deposits or packages, automatic card or UPI reversal (the desk does it on the terminal).

## 5. Discount limits and price changes

| Role | Default limit (owner can change) |
|---|---|
| Owner | none |
| Manager | 100% |
| Front desk | 10% |
| Staff, Assistant | 0% |

| Rule | Detail |
|---|---|
| What counts | All reductions on the ticket together: line discounts, bill discount, lowered prices. Percent = reduction / list value (price x quantity plus add-ons) |
| When checked | Every time a discount or price is set, and after lines are removed (a fixed discount grows in percent). On the server, in the saving transaction |
| Over the limit | 403 `{code:'approval_needed', percent, limit, approvers[]}`. Desk picks a manager or owner whose limit covers it and types their PIN (the existing 4 to 8 digit staff PIN) |
| Wrong PIN | 5 wrong in 15 minutes per approver blocks that approver's PIN for 15 minutes; each failure is logged |
| No PIN set | That person cannot approve; the dialog says to set one in Staff |
| Reason | Required for every discount and price change |
| Price change on a ticket | New unit price, up or down, on an unpaid line. Kept beside `list_price`. Front desk and above; lowering counts against the limit, raising needs no approval |
| Booked price | A visit's agreed price is its list price |
| Price in catalogue | `catalog.manage` as today; old and new price go to the audit log, also per-person prices |

```
Discount  (o) %  ( ) amount  [ 25 ]   Reason [ Regular client ]
Your limit is 10%. Approver [ Meena (manager) v ]  PIN [ **** ]
```

PINs cross the salon network unencrypted until HTTPS exists (risk R3 in [connect.md](../research/connect.md)). Left out: limits by amount or per person, coupon codes, approval from a phone.

## 6. Commission

Zenoti lets one service's commission be split, for example 70/30 ([help][ze-split]).

| Rule | Detail |
|---|---|
| Rule | Percent, or fixed amount per unit |
| Target | One service or product, a category, all services, or all products |
| For | One person, or everyone |
| Which rule wins | person+item, person+category, person+all, item, category, all. One only. None = no commission |
| Base | Setting: **after discount** (default) = line `base`; or before discount = list value without tax. Tax is never included |
| Fixed | Amount x quantity, unaffected by discounts |
| Two people | Shares in percent adding to 100. Each person's own rule applies to their share of the base (or of the fixed amount) |
| Set who | On the ticket before payment. `performed_by_user_id` stays the main person. A line with nobody earns nothing and is listed as "No person" |
| Written when | Bill paid: one entry per person per line, with the rule as it was. Later rule changes never recalculate |
| Refund | Negative entries in proportion to the amount refunded, dated the refund. If already paid out, it comes off the next payout |
| Adjustment | Owner: amount and reason, plus or minus |
| Paid out | "Mark as paid" puts every unpaid entry of the person up to the end date into one payout. Those entries never change. Only the owner can cancel a payout, with a reason |

```
Pay     From [1 Dec] To [31 Dec]
Person   Services base  Product base  Commission  Tips  Adjust   Due
Asha          42,000       3,500        6,475     800      0    7,275   [Details] [Mark as paid]
Details: date | bill | service | share | base | rule | commission
Settings > Commission: who | target | % or amount        base: (o) after ( ) before discount
```

Staff see "My pay": their own entries only. Edge cases: negative due is carried forward. A person who left still appears while something is unpaid. Bills paid before the upgrade get nothing. Left out: tiers and targets (entries keep base and date, so they can be added), deducting product cost, salary and payroll, recalculation.

## 7. Tips

| Rule | Detail |
|---|---|
| Entry | Field at payment, or "Add tip" afterwards. Same method as that payment; never points |
| Per person | Default: split among the bill's service people by line value. Editable |
| Not a sale | Not in bill total, tax, points, discounts or commission |
| Records | Cash handed straight to the staff member is not recorded |
| Paid out | At day close from the drawer ("Pay tips"), or later with a payout by any method. Both are payouts; one from the drawer adds a cash entry |
| Report | Per person and period, by method, paid and unpaid |

A compulsory service charge is not a tip and is left out, as are pooling rules and card fee deductions.

## 8. Roles

Keys `cashier` and `stylist` stay. Shown names: **Owner, Manager, Front desk, Service staff** (was "Staff (own work)"), **Assistant, Accountant**. All message files.

| Permission | Owner | Manager | Front desk | Service staff | Assistant | Accountant |
|---|---|---|---|---|---|---|
| `orders.use` | Y | Y | Y | Y | - | - |
| `orders.item.cancel` | Y | Y | - | - | - | - |
| `appointments.use` (own without manage) | Y | Y | Y | Y | Y | - |
| `appointments.manage` | Y | Y | Y | - | - | - |
| `appointments.override` | Y | Y | - | - | - | - |
| `schedule.manage` | Y | Y | - | - | - | - |
| `bills.manage` | Y | Y | Y | - | - | - |
| `payments.correct` (new) | Y | Y | - | - | - | - |
| `refunds.view` (new) | Y | Y | Y | - | - | Y |
| `refunds.create` (new) | Y | Y | PIN | - | - | - |
| `refunds.other-method` (new) | Y | - | - | - | - | - |
| `cash.day` open, close, entries, expenses (new) | Y | Y | Y | - | - | - |
| `cash.view` past days and reports (new) | Y | Y | Y | - | - | Y |
| `cash.reopen` (new) | Y | Y | - | - | - | - |
| `tips.payout` (new) | Y | Y | Y | - | - | - |
| `pay.own` (new) | Y | Y | Y | Y | Y | - |
| `pay.view-all` (new) | Y | Y | - | - | - | Y |
| `pay.manage` rules, payouts, adjustments (new) | Y | - | - | - | - | - |
| `audit.view` (new) | Y | - | - | - | - | - |
| `customers.use` | Y | Y | Y | Y | Y | - |
| `customers.delete` | Y | Y | - | - | - | - |
| `records.view-all` | Y | Y | Y | - | - | - |
| `reports.view` | Y | Y | - | - | - | Y |
| `catalog.manage` | Y | Y | - | - | - | - |
| `staff.manage` | Y | Y | - | - | - | - |
| `staff.privileged.manage` | Y | - | - | - | - | - |
| `settings.manage` | Y | Y | - | - | - | - |
| `tax.manage` | Y | Y | - | - | - | - |
| `printers.manage` | Y | Y | - | - | - | - |
| `printers.print` | Y | Y | Y | Y | Y | Y |
| `cloud.manage` | Y | - | - | - | - | - |
| `mobile-access.manage` | Y | Y | - | - | - | - |
| `support.use` | Y | Y | Y | Y | Y | Y |
| `database.manage` | Y | - | - | - | - | - |
| `network.manage` | Y | - | - | - | - | - |

- `ALL_STAFF` today means every role key. It must be listed by name, or the new roles get everything.
- The accountant reads through reports (including a bill and credit note register with client name and GSTIN), never through client or ticket screens. Every write route needs a permission the accountant lacks.
- Assistant: does services (can be assigned and share commission), sees own lines, marks arrived, start, done.
- A small salon needs only Owner and Service staff. Left out: custom roles and per-person switches.

## 9. Audit log

| Recorded | Actions |
|---|---|
| Money | discount, price change, payment correction, refund, ticket cancel, line cancel, tip change, points adjust or check |
| Cash | open, close, reopen, cash entry, void |
| Pay | rule change, payout, payout cancel, adjustment |
| People and access | staff add, change, leave, sign-in given or removed, role, PIN set, wrong approval PIN, failed sign-in |
| Setup | catalogue price, tax and loyalty settings, discount limits, network access, phone paired or revoked |
| Data | export, import, restore, database download |

| Rule | Detail |
|---|---|
| Entry | When, who (id, name, role as then), action, record, amount, reason, approver, before and after (no passwords, PINs, client phone or notes) |
| Written | Inside the same transaction as the change |
| Cannot edit | No API to change or delete; database triggers refuse both. Someone with the computer's files can still alter it: say so, do not promise tamper-proof |
| Export, backup | Part of both. Import **adds** missing entries, never clears. Restore first keeps the current entries and merges them into the restored file, then logs the restore |
| Read | Owner: table with date, person, action filters and search; CSV |

Never pruned in the first version. Visit changes stay in `visit_events`.

## 10. Staff report for RevFlo

From [connect.md](../research/connect.md) section 2; RevFlo's code was not reread.

| RevFlo field | Source |
|---|---|
| totals `collected, refunded, net, bill_count` | `payments`, tips excluded |
| rows `staff_id, name` | who **collected** (`payments.user_id`) |
| `collected, refunded, net, bill_count, payment_breakdown` | `payments` of that person |
| `avg_ticket` | net / bill_count, 0 if none |
| `orders_taken` | tickets created (`orders.user_id`) |
| `estimated` | true for rows from before the upgrade, attributed to the ticket's creator |

Add `staff` to `LIVE_REPORT_VIEWS`. It is a new value of the existing `view` key, so **no wire protocol change**. Work done per person, commission and tips are not sent: that would need new RevFlo screens (later).

## 11. Data: one migration, to schema 9

| Table | Columns |
|---|---|
| `users` (rebuild) | same columns; role check adds `assistant`, `accountant`; recreate the phone index |
| `payments` (new) | id, bill_id, refund_id?, kind (payment, tip, refund, correction), method, amount (signed), tip (signed), at, business_date, user_id?, cash_day_id?, transaction_id?, note?, client_request_id? unique |
| `loyalty_ledger` (add) | points (signed integer, default 0), reason (earn, redeem, expire, take_back, give_back, adjust, opening), refund_id?, created_by? |
| `cash_days` (new) | id, drawer_id default 'main', number, business_date, status (open, closed), opened_at, opened_by, opening_float, closed_at?, closed_by?, left_in_drawer?, counted (JSON)?, difference_reason?, version; unique open per drawer |
| `cash_day_reports` (new) | cash_day_id, revision, report (JSON), created_at, created_by, reopen_reason? |
| `cash_movements` (new) | id, cash_day_id?, kind (in, out, expense, payout), method, amount, category_id?, note?, payout_id?, business_date, at, user_id, voided_at?, voided_by?, void_reason?, client_request_id? unique |
| `expense_categories` (new) | id, key? (built-in, translated), name?, is_active, sort_order |
| `refunds` (new) | id, number unique, bill_id, order_id, business_date, at, user_id, approved_by?, reason, note?, subtotal, tax_amount, tax_breakdown, round_off, total, tax_adjustable, document (JSON: titles, seller, client, original number and date), client_request_id unique |
| `refund_lines` (new) | id, refund_id, order_item_id, quantity, amount, taxable, tax_amount, tax_breakdown, restocked |
| `order_items` (add) | list_price?, price_reason?, price_changed_by?, price_approved_by? |
| `orders` (add) | discount_by?, discount_approved_by? |
| `order_item_staff` (new) | order_item_id, staff_id, share; primary key both |
| `commission_rules` (new) | id, staff_id? , target (item, category, services, products), target_id?, kind (percent, fixed), value, updated_at; unique (staff, target, target_id) |
| `commission_entries` (new) | id, staff_id, bill_id?, order_item_id?, refund_id?, business_date, at, share, base, rule_kind?, rule_value?, amount, reason?, payout_id? |
| `tip_entries` (new) | id, payment_id, bill_id, staff_id, method, amount (signed), business_date, payout_id? |
| `payouts` (new) | id, staff_id, from_date, to_date, commission, tips, adjustments, total, method, paid_at, paid_by, cancelled_at?, cancelled_by?, cancel_reason?, client_request_id? unique |
| `audit_log` (new) | id (text), at, user_id?, user_name?, role?, action, entity, entity_id?, amount?, reason?, approved_by?, before (JSON)?, after (JSON)?; triggers refuse update and delete |
| settings (keys) | `discount_limits` (JSON), `commission_base` |

Old data, in a function that also runs after import of an older file:

- `payments` from `bills.payment_details`; a paid amount with no readable list becomes one row, method `unknown`. `cash_day_id = 'before'`, so no day picks them up.
- `loyalty_ledger.points` = amount / redeem value, negative for debits. A client whose `loyalty_points` differ from the sum gets an `opening` entry for the difference.
- `list_price` = `unit_price`; `order_item_staff` is filled only for unpaid tickets.
- Import of an older file must **clear the new money tables first** (they would point at other bills), then run the above. Add new tables to `IMPORT_ORDER`.

## 12. API (under `/api`)

| Method and path | Does | Permission |
|---|---|---|
| POST `/bills/:id/payment` (add `tip`, `tip_shares`) | Pay | `bills.manage` |
| POST `/bills/:id/tip` | Tip after payment | `bills.manage` |
| POST `/bills/:id/payments/:paymentId/correct` `{method or remove, reason}` | Correction | `payments.correct` |
| POST `/bills/:id/applyDiscount` (add `approval {approver_id, pin}`) | Discount | `bills.manage` + limit |
| POST `/orders/:id/items/:itemId/price` `{price, reason, approval}` | Price change | `bills.manage` + limit |
| PUT `/pay/items/:itemId/staff` | Who and shares, unpaid only | `bills.manage` |
| GET, PUT `/discounts/limits` | Limits | `settings.manage` (own limit: any) |
| GET `/refunds/refundable/:billId` | What is left, per line and method | `refunds.view` |
| POST `/refunds`; GET `/refunds`, `/refunds/:id`; POST `/refunds/:id/print` | Credit notes | create (or approval); `refunds.view` |
| GET `/cash/current`; POST `/cash/open`, `/cash/:id/close` | Day | `cash.day` |
| POST `/cash/movements`, `/cash/movements/:id/void`; GET, POST, PUT `/cash/categories` | Entries | `cash.day` |
| POST `/cash/:id/reopen` | Reopen | `cash.reopen` |
| GET `/cash/days`, `/cash/days/:id?revision=`; POST `.../print` | Past reports | `cash.view` |
| GET `/customers/:id/wallet` (now points); POST `/customers/:id/points`, `/points/check` | Points | `records.view-all`; adjust: owner, manager (`payments.correct`) |
| GET `/pay?from&to`, `/pay/:staffId`; GET `/pay/mine` | Pay report | `pay.view-all`; `pay.own` |
| GET, PUT `/pay/rules`; POST `/pay/adjustments`, `/pay/payouts`, `/pay/payouts/:id/cancel` | Pay | `pay.manage` (tips-only payout: `tips.payout`) |
| GET `/audit?from&to&user&action&q`, `/audit/export` | Log | `audit.view` |
| GET `/reports/register?from&to` | Bills and credit notes with tax | `reports.view` |

New money actions publish live topics `tickets` and `cash`, without data.

## 13. Work packages

M1 creates every table, permission, route stub, shared type, empty i18n namespace, navigation entry, settings tabs (discounts, commission) and the function signatures other packages call (`onBillPaid`, `onRefund`, `redeemPoints`, `addCashEntry`, `approve`, `audit`). Later packages fill their own files.

| WP | Contents and files | Tests that prove it | Needs |
|---|---|---|---|
| M1 Foundations | `db.ts`, `shared/{permissions,money-types}.ts`, `routes/{index,database}.ts`, stubs, `services/{audit,line-money,approval}.ts`, `lib/{types,navigation}.ts`, `Sidebar.tsx` | `migration`: payments and points backfill, `before` rows, users rebuild keeps sign-ins. `import`: round trip, older file, audit merge, restore keeps log, triggers. `permissions`: full table, new roles refused on every write. `line-money`: each tax mode, 0 and 2 digits. `approval`: limit, rate limit | scheduler 5 to 7 |
| M2 Payments | `routes/{bills,orders}.ts`, `completeOrder` hook in `order-totals.ts`, `components/tickets/{BillActions,CashFields,PaymentMethodSelect}.tsx` (with places for M3, M6, M8 dialogs) | `payments`: split, change, tip, correction, repeat request, paid ticket cannot reopen | M1 |
| M3 Discounts and prices | `services/{order-totals,orders}.ts`, `routes/{orders,order-items}.ts`, discount route in `routes/bills.ts`, `routes/discounts.ts`, new `components/tickets/DiscountDialog.tsx`, new settings tab | `discounts`: each role, fixed discount after removal, add-on price ignored, approval recorded, unchanged totals tests pass | M2 |
| M4 Points | `services/loyalty.ts`, `routes/{customers,settings}.ts`, `LoyaltyTab.tsx`, customers page | `loyalty`: earn, spend, expiry order, refund take and give back, negative, copy equals sum | M2 |
| M5 Day close | `routes/cash.ts`, `services/cash-day.ts`, `printers/day-report.ts`, `app/(dashboard)/cash/` | `cash-day`: expected per method, pickup rule, void, difference reason, reopen keeps revision, two closes | M2 |
| M6 Refunds | `routes/refunds.ts`, `services/refunds.ts`, `printers/credit-note.ts`, `components/refunds/` | `refunds`: parts add to the bill in INR, KWD, JPY; snapshot tax after a rate change; method caps; stock; number series; deadline flag | M2 |
| M7 Reports | `services/{sales-dataset,live-reports}.ts`, `routes/reports.ts`, dashboard | `reports`, `live-reports`: refunds by date, negative day, tips excluded, staff view fields, estimated rows | M2; rows of M6 written by the test |
| M8 Commission and tips | `services/commission.ts`, `routes/pay.ts` (includes item staff and tip payout), `app/(dashboard)/pay/`, `components/pay/` | `pay`: rule order, two people, both bases, refund after payout, locked entries, payout from drawer | M2 |
| M9 Audit | `routes/audit.ts`, audit page, `audit()` calls in `routes/{staff,products,settings,auth,database,tax-packs}.ts`, `services/connect/service.ts` | `audit`: each action writes one entry; no secrets; owner only | M3, M4 (`settings.ts`) |
| M10 Roles in screens | Role names in messages, `components/staff/PersonForm.tsx`, hiding by permission in `pos/page.tsx`, orders and dashboard | `roles`: assistant and accountant walkthrough with `run` | M7 (dashboard), M3 |

**Order:** M1, then M2, then **M3, M4, M5, M6, M8 side by side** (M7 too), then M9, then M10. M3 alone touches `bills.ts` and `order-totals.ts` in that group. Each adds text only inside its own namespace. Every package passes `npm test`.

## 14. Not confirmed

- Other products' handling of points and commission on refund, and reopening a cash-up: not found in searches.
- India: daily restart of the credit note series; notes after the 30 November limit; composition credit note; points as payment or discount; tips outside GST.
- Whether RevFlo accepts a negative day, and FloConnect passes the `staff` view unchanged: neither was run.
- Default limits (100 / 10 / 0%) and loyalty 1% are guesses. Ask salon owners.

[fr-loy]: https://www.fresha.com/help-center/knowledge-base/clients/101621-set-up-and-manage-client-loyalty-points
[fr-ref]: https://www.fresha.com/help-center/knowledge-base/sales/101344-refund-a-sale
[ph-cash]: https://support.phorest.com/hc/en-us/articles/360017503060
[ze-split]: https://help.zenoti.com/en/configuration/pos-configurations/essentials/configure-prompt-for-split-commissions.html
[r53]: https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/rules/cgst_rules/active/chapter6/rule53_v1.00.html
