# Salon software today, and what FloSalon still needs

Researched 31 December 2026. Code checked on branch `feat/salon-roadmap` by reading and searching it. The app was not run.

| Point | Meaning |
|---|---|
| Counts | How many of the 10 products named the feature on an official page. A **minimum**: "not found" does not mean "missing". |
| Depth | Vendor pages, no trials; many help links judged by title only. Mindbody, Zylu and Invoay are not covered. |
| Priority, verdicts, "offline way" | My judgement, not web claims. |
| Short names | Fr Fresha, Va Vagaro, Ze Zenoti, Ph Phorest, Bo Boulevard, Sq Square, GG GlossGenius, Mm Mangomint, Di DINGG, Mi MioSalon |

## 1. Products

| Product | Offers, beyond calendar and checkout | Price model | Notable |
|---|---|---|---|
| Fresha | Marketplace, register, packages, forms | Official page showed two plans marked "Subscription: Free" plus paid add-ons ([page][fr-p]). A third party says US $19.95 solo or $14.95 per team member, and free is gone ([review][fr-3]). **Sources disagree.** | Reported 20% fee on new marketplace clients ([review][fr-3]) |
| Vagaro | Booking, payroll, forms, inventory | US $30 a month ($23.99 for first 6 months), plus add-ons ([official][va-p]) | QR self check-in add-on ([official][va-p]) |
| Zenoti | Chains and spas: kiosk, back-bar, payroll | Quote only ([official][ze-p]) | Self check-in kiosk ([official][ze-k]) |
| Phorest | Courses, stock, cash up | Quote only ([official][ph-p]) | Patch tests listed ([official][ph-p]) |
| Boulevard | Premium salons and spas | Per location, from $159 monthly or $143 on yearly billing ([official][bo-s], [pricing][bo-p]) | Cash register close ([help][bo-cash]) |
| Square Appointments | General POS with booking | Per location: $0, $49, $149 or custom, plus card fees ([official][sq-p]) | Books into processing time ([official][sq-p]) |
| GlossGenius | Solo and small beauty | $28, $56, $168 monthly; less yearly ([official][gg-p]) | Client-facing card reader ([official][gg-pos]) |
| Mangomint | Front-desk flow | $120 per location + $10 per user monthly ([official][mm-new]) | Virtual waiting room ([official][mm-vwr]) |
| DINGG (India) | GST, WhatsApp, biometric attendance | No price on official pages read. A marketplace listing shows Rs 20,000 a year ([IndiaMART][di-3]). | Walk-in tokens ([official][di-barb]) |
| MioSalon (India) | GST, packages, split commission | Official: $5 a month; currency for India unclear ([official][mi-p]). Others say Rs 1,500 ([AppAdvisor][mi-3]) or $49 ([Software Advice][mi-4]). **Sources disagree.** | Register close with variance ([official][mi-pos]) |

No official page read described an offline mode. Zenoti calls itself cloud-based ([official][ze-p]). Offline looks like a real difference for FloSalon, but "no competitor works offline" is **not confirmed**.

## 2. Features

**Fix first:** loyalty settings and wallet spending exist, but no code adds points. `loyalty_ledger` only ever gets `debit` rows (`main/routes/bills.ts`). Confirm by paying a bill in a test store.

### Appointments and queue

| Feature | Have it (of 10) | Priority | FloSalon today | Offline way |
|---|---|---|---|---|
| Day calendar per staff | **10**: [Fr][fr-s] [Va][va-cal] [Ze][ze-h] [Ph][ph-f] [Bo][bo-sch] [Sq][sq-p] [GG][gg-cal] [Mm][mm-sch] [Di][di] [Mi][mi-s] | Must | **Yes**: `appointments/DayGrid.tsx`, `main/services/appointments.ts` | Already local |
| Walk-ins beside bookings | **4**: [Ze][ze-f] [Ph][ph-walk] [Di][di-barb] [Mi][mi-s] | Must | **Partly**: a ticket needs no booking; no waiting list | Local |
| Waitlist for a full slot | **9**: [Fr][fr-s] [Va][va-ob] [Ze][ze-w] [Ph][ph-f] [Bo][bo-sch] [Sq][sq-p] [GG][gg-w] [Mm][mm-sch] [Di][di] | Useful | **No** | Local list, `wa.me` message |
| Walk-in token queue | **1**: [Di][di-barb] | Useful (India) | **No** | Daily token counter |
| Chairs, rooms, machines | **10**: [Fr][fr-s] [Va][va-p] [Ze][ze-p] [Ph][ph-room] [Bo][bo-sch] [Sq][sq-p] [GG][gg-cal] [Mm][mm-res] [Di][di] [Mi][mi-s] | Useful | **No** (`planning.md` removed tables) | Same clash check as staff |
| Buffer and processing time | **10**: [Fr][fr-s] [Va][va-cal] [Ze][ze-h] [Ph][ph-gap] [Bo][bo-sch] [Sq][sq-p] [GG][gg-cal] [Mm][mm-proc] [Di][di] [Mi][mi-s] | Must | **No**: one duration per booking | Extra minutes per service |
| Recurring appointments | **5**: [Va][va-cal] [Ph][ph-rec] [GG][gg-cal] [Mm][mm-rec] [Mi][mi-s] | Later | **No** | Create copies when booking |
| Deposit rules | **10**: [Fr][fr-s] [Va][va-ob] [Ze][ze-pay] [Ph][ph-dep] [Bo][bo-ob] [Sq][sq-p] [GG][gg-p] [Mm][mm-dep] [Di][di-ob] [Mi][mi-ob] | Useful | **No** | Record cash or UPI advance; use at checkout |
| No-show fee or rule | **5**: [Va][va-ob] [Ze][ze-pay] [Ph][ph-p] [Sq][sq-p] [GG][gg-p] | Useful | **Partly**: `no_show` status only | Count no-shows; ask for an advance |
| Online booking | **10**: [Fr][fr-s] [Va][va-ob] [Ze][ze-h] [Ph][ph-ob] [Bo][bo-ob] [Sq][sq-p] [GG][gg-p] [Mm][mm-ob] [Di][di-ob] [Mi][mi-ob] | Later | **No** (README) | Needs a hosted relay that syncs later |
| Reminders | **9**: [Fr][fr-s] [Va][va-p] [Ze][ze-h] [Ph][ph-rem] [Bo][bo-msg] [Sq][sq-p] [GG][gg-p] [Di][di-wa] [Mi][mi-s] | Must | **Partly**: manual `wa.me` link (`AppointmentDetails.tsx`) | "Remind tomorrow" list |

### Tickets and money

| Feature | Have it (of 10) | Priority | FloSalon today | Offline way |
|---|---|---|---|---|
| Ticket, bill, split payment | All are POS; page seen for **7**: [Fr][fr-pos] [Ph][ph-f] [Bo][bo-pay] [Sq][sq-p] [GG][gg-pos] [Di][di-barb] [Mi][mi-pos] | Must | **Yes**: `routes/orders.ts`, `bills.ts`; a person per line | Already local |
| Tips per staff | **9**: [Fr][fr-pos] [Ze][ze-pr] [Ph][ph-tip] [Bo][bo-pay] [Sq][sq-staff] [GG][gg-pos] [Mm][mm-tip] [Di][di-st] [Mi][mi-pos] | Must | **No** | Tip field on payment, kept apart from sales |
| Memberships | **9**: [Fr][fr-pos] [Va][va-p] [Ze][ze-p] [Ph][ph-mem] [Bo][bo-mem] [GG][gg-p] [Mm][mm-mem] [Di][di-mem] [Mi][mi-spa] | Must | **No** | Local plan, expiry, benefit ledger |
| Prepaid session packages | **9**: [Fr][fr-pos] [Va][va-p] [Ze][ze-p] [Ph][ph-pkg] [Bo][bo-mem] [GG][gg-p] [Mm][mm-pkg] [Di][di-mem] [Mi][mi-pos] | Must | **No** | Sell N sessions; deduct at checkout |
| Gift cards or vouchers | **10**: [Fr][fr-pos] [Va][va-p] [Ze][ze-p] [Ph][ph-gc] [Bo][bo-ob] [Sq][sq-gc] [GG][gg-p] [Mm][mm-gc] [Di][di-gc] [Mi][mi-pos] | Useful | **No** | Code and balance ledger; printed voucher |
| Loyalty points | **7**: [Fr][fr-f] [Va][va-p] [Ze][ze-h] [Ph][ph-loy] [Bo][bo-loy] [Di][di-loy] [Mi][mi-pos] | Useful | **Partly, broken** (see above) | Credit the ledger when a bill is paid |
| Cash drawer and day close | **6**: [Fr][fr-reg] [Ph][ph-cash] [Bo][bo-cash] [Mm][mm-cash] [Di][di-barb] [Mi][mi-pos] | Must | **Partly**: drawer opens (`routes/printers.ts`); no close | Float, cash in/out, counted against expected |
| Expenses or petty cash | **4**: [Fr][fr-pc] [Ph][ph-p] [GG][gg-f] [Mi][mi-pos] (mostly petty cash) | Useful | **No** | Local entries in day close |
| Refunds | Not researched | Must | **No** (`sales-dataset.ts`: "no refunds table yet") | Refund rows that reverse tax, stock, commission |

### Staff

| Feature | Have it (of 10) | Priority | FloSalon today | Offline way |
|---|---|---|---|---|
| Service commission | **10**: [Fr][fr-f] [Va][va-pay] [Ze][ze-pr] [Ph][ph-ros] [Bo][bo-com] [Sq][sq-staff] [GG][gg-f] [Mm][mm-com] [Di][di-st] [Mi][mi-hair] | Must | **No**: sales per person only (`routes/reports.ts`) | Rule per person or service; save on bill line |
| Product commission | **7**: [Fr][fr-pos] [Ze][ze-pr] [Ph][ph-ros] [Bo][bo-com] [Mm][mm-com] [Di][di-st] [Mi][mi-pos] | Must | **No** | Same rules for retail lines |
| Tiered or target commission | **7**: [Fr][fr-f] [Ze][ze-h] [Ph][ph-ros] [Bo][bo-com] [Mm][mm-staff] [Di][di-st] [Mi][mi-hair] | Useful | **No** | Compute per pay period |
| One line split between people | **2**: [Ze][ze-k] [Mi][mi-pos] | Useful | **No**: one person per line | Share table with percentages |
| Shifts and rota | **9**: [Fr][fr-f] [Va][va-cal] [Ze][ze-h] [Ph][ph-ros] [Bo][bo-shift] [Sq][sq-sh] [Mm][mm-hrs] [Di][di-st] [Mi][mi-s] | Must | **No** | Weekly hours; grey out other time |
| Leave and days off | **6**: [Fr][fr-s] [Va][va-cal] [Ze][ze-pr] [Ph][ph-off] [Mm][mm-off] [Di][di-st] | Must | **No** | Leave entry blocks the calendar |
| Attendance clock | **9**: [Fr][fr-p] [Va][va-pay] [Ph][ph-p] [Bo][bo-clock] [Sq][sq-staff] [GG][gg-p] [Mm][mm-clock] [Di][di-st] [Mi][mi-h] | Useful | **No** | PIN in/out at the desk; biometric later |

### Inventory

| Feature | Have it (of 10) | Priority | FloSalon today | Offline way |
|---|---|---|---|---|
| Retail stock and low alert | **10**: [Fr][fr-f] [Va][va-inv] [Ze][ze-i] [Ph][ph-inv] [Bo][bo-s] [Sq][sq-inv] [GG][gg-inv] [Mm][mm-ret] [Di][di-inv] [Mi][mi-pos] | Must | **Partly**: quantity and threshold (`products.ts`); no history | Stock ledger |
| Back-bar use per service (recipes) | **5**: [Ze][ze-h] [Ph][ph-bb] [Mm][mm-bb] [Di][di-inv] [Mi][mi-hair] | Useful | **No** | Amount per service; deduct at checkout |
| Suppliers and purchases | **9**: [Fr][fr-f] [Va][va-inv] [Ze][ze-i] [Ph][ph-po] [Bo][bo-sup] [Sq][sq-inv] [Mm][mm-po] [Di][di-inv] [Mi][mi-p] | Useful | **No** | Purchase adds stock and cost |
| Stock counts | **4**: [Ze][ze-i] [Ph][ph-inv] [Sq][sq-inv] [GG][gg-inv] | Useful | **No**: manual adjust only | Count sheet, variance, adjustment |

### Client records

| Feature | Have it (of 10) | Priority | FloSalon today | Offline way |
|---|---|---|---|---|
| Profile and visit history | Seen for **2**, likely more: [Fr][fr-s] [Bo][bo-cl] | Must | **Partly**: visits and spend; no history view; notes not on the form | Local |
| Consultation and consent forms | **9**: [Fr][fr-f] [Va][va-f] [Ze][ze-f] [Ph][ph-forms] [Bo][bo-forms] [GG][gg-p] [Mm][mm-forms] [Di][di-forms] [Mi][mi-spa] | Useful | **No** | Form and signature on the desk; print |
| Allergies | **4**: [Fr][fr-s] [Ze][ze-f] [Bo][bo-cl] [Mi][mi-spa] | Must | **No** | Field with warning on booking and ticket |
| Patch test record | **2**: [Ph][ph-p] [Mi][mi-hair] | Useful | **No** | Date and result; warn before colour |
| Colour formulas | **2**: [Ze][ze-h] [Mi][mi-hair] | Must (colour salons) | **No** | Text per visit, shown next time |
| Before and after photos | **5**: [Va][va-f] [Ze][ze-h] [Ph][ph-forms] [Bo][bo-forms] [GG][gg-ch] | Later | **No** | Files in data folder; include in backup |

### Marketing, reports, branches

| Feature | Have it (of 10) | Priority | FloSalon today | Offline way |
|---|---|---|---|---|
| Campaigns, birthday, win-back | **9**: [Fr][fr-f] [Va][va-p] [Ze][ze-p] [Ph][ph-mkt] [Bo][bo-mkt] [GG][gg-p] [Mm][mm-mkt] [Di][di-mkt] [Mi][mi-ob] | Useful | **No** | Filtered list plus `wa.me`; no bulk send |
| Reports | **10**: [Fr][fr-f] [Va][va-p] [Ze][ze-pay] [Ph][ph-rep] [Bo][bo-rep] [Sq][sq-p] [GG][gg-f] [Mm][mm-rep] [Di][di-rep] [Mi][mi-p] | Must | **Partly**: summary, sales, staff, top services; no export found | Local queries and CSV |
| Several branches | **10**: [Fr][fr-p] [Va][va-p] [Ze][ze-h] [Ph][ph-f] [Bo][bo-s] [Sq][sq-inv] [GG][gg-p] [Mm][mm-loc] [Di][di-br] [Mi][mi-p] | Later | **No**: phone reports only (`services/connect/`) | Each branch keeps its data; merge reports |

## 3. Roles

### How others do it

| Product | Access model |
|---|---|
| Phorest | By category (appointments, clients, purchase, manager and more), per person or position ([help][ph-acc]) |
| Booksy (not in the 10) | Staffer, Reception, Manager grids ([official][bk-team]) |
| Mindbody | Permission groups ([official][mb-team]) |
| MioSalon | Editable custom roles ([help][mi-roles]) |
| GlossGenius | None, view, or view and edit levels ([vendor blog][gg-perm]) |

### People by salon size (my judgement, not researched)

| Person | Small (1-4) | Medium (5-15) | Large (16+ or chain) | Role to use |
|---|---|---|---|---|
| Owner | Works a chair and the desk | Yes | May be away | Owner |
| Manager | Rarely | Yes | One per branch | Manager |
| Receptionist, cashier | Owner does it | One or two | Several | Front desk (today `cashier`) |
| Stylist, beautician | 1 to 3 | Many | Many | Stylist |
| Therapist (spa, skin) | Sometimes | Yes | Yes | Stylist, with a job title |
| Assistant, junior | Sometimes | Yes | Yes | **New:** Assistant |
| Inventory person | No | Part-time duty | Yes | A permission switch, not a role |
| Accountant | Outside | Outside | In-house or outside | **New:** Accountant (read only) |

### Gaps in `shared/permissions.ts`

| Today | Problem |
|---|---|
| Four roles: owner, manager, cashier, stylist | No accountant or assistant |
| `orders.use` is all staff; creating a ticket checks no discount permission (`routes/orders.ts`) | A stylist can send a discounted ticket |
| `bills.manage` covers payment and discount together | No discount limit for the desk |
| `customers.use` is all staff | Stylists can read and edit every phone number |
| The per-staff category limit is used by the screen (`pos/page.tsx`) | It guides the user; I found no server check |
| No audit log table in `main/db.ts` | Price, discount and cancel changes are hard to trace |

### Proposed table

Y = yes, Own = own work only, View = read only, Opt = owner can switch on, - = no.

| Permission | Owner | Manager | Front desk | Stylist | Assistant | Accountant |
|---|---|---|---|---|---|---|
| Book and change appointments | Y | Y | Y | Opt | - | - |
| See appointments | Y | Y | Y | Own | Own | - |
| Create tickets | Y | Y | Y | Y | - | - |
| Take payment | Y | Y | Y | - | - | - |
| Discount above the set limit | Y | Y | - | - | - | - |
| Refund or cancel a paid bill | Y | Y | - | - | - | - |
| Open and close the cash day | Y | Y | Y | - | - | View |
| Enter expenses | Y | Y | Opt | - | - | View |
| Client notes, allergies, formulas | Y | Y | Y | Y | View | - |
| Client phone numbers | Y | Y | Y | Opt | - | - |
| Export client list | Y | Opt | - | - | - | - |
| Sell or redeem packages and vouchers | Y | Y | Y | - | - | View |
| Services and prices | Y | Y | - | - | - | View |
| Stock and purchases (inventory switch) | Y | Y | Opt | Opt | Opt | View |
| Sales and tax reports | Y | Y | - | - | - | View |
| Own commission and tips | Y | Y | Own | Own | Own | - |
| Everyone's commission and pay | Y | Opt | - | - | - | View |
| Staff, rota, leave approval | Y | Y | - | - | - | - |
| Settings, tax, printers | Y | Y | - | - | - | - |
| Backup, cloud, owner accounts | Y | - | - | - | - | - |

A small salon needs only Owner and Stylist. Offer the other roles, but do not force them.

## 4. Apps and screens

| FloCafe idea | Salon equivalent | Do real salons use it? | Verdict |
|---|---|---|---|
| Waiter app | Stylist phone view: my day, client notes, add service, done | A staff app was found for all 10: [Fr][fr-app] [Va][va-s] [Ze][ze-h] [Ph][ph-app] [Bo][bo-msg] [Sq][sq-staff] [GG][gg-cal] [Mm][mm-app] [Di][di-app] [Mi][mi-s] | **Build after money features.** A web page on salon Wi-Fi. First check how the app serves other devices. |
| Kitchen display (KDS) | Service floor board: waiting, in service, ready to pay, who is free | Partly: staff see waiting clients ([Mm][mm-vwr]) and queue status ([Ze][ze-k]) | **Build as a desk screen**, not a separate app. Ticket state `in-service` exists. |
| Kitchen ticket (KOT) | Service slip for the stylist: client, services, notes | Pre-printed salon ticket pads are sold ([Amazon][amz]). No software printing them was found. | **Small optional print**, off by default. |
| Token display | Waiting-area queue screen: now serving, next | DINGG shows a token queue ([official][di-barb]), not clearly a public screen. Vendors sell TV token screens for salons ([InCue][incue], [E-Token][etoken]). Real use is **unknown**. | **Later**, for busy walk-in salons. No phone numbers on screen. |
| Customer display | Second screen: bill, total, UPI QR, tip | GG has a client-facing reader ([official][gg-pos]); Ze mentions invoice mirroring ([official][ze-k]). Mm has a front desk display ([help][mm-fd]); its content could not be read. | **Later.** A printed UPI QR covers most of it. |
| Self-order kiosk | Self check-in tablet or QR | Found for 6: [Va][va-p] [Ze][ze-k] [Ph][ph-ci] [Mm][mm-ci] [Di][di-barb] [Mi][mi-spa] | **Not needed now.** The desk is staffed. |
| QR ordering | Client booking page | All 10 have online booking (section 2) | **Later, but important.** Needs a hosted relay. The desk calendar stays the master; web requests wait for approval. |
| Kitchen stations | Colour bar or per-room screens | Not found | **Not needed.** |

## 5. Build these 15 first

Ranked by my judgement: money and trust, then repeat visits, then daily running. Fix the loyalty bug before these.

| # | Feature | Why |
|---|---|---|
| 1 | Day close: float, cash in/out, expenses, count, difference | The owner must trust the cash every night. |
| 2 | Refunds, discount limits and audit log | Fixes wrong bills and stops quiet leaks. |
| 3 | Commission (service and product) with pay report | All 10 have service commission; doing it on paper is slow. |
| 4 | Tips per staff member | Staff money must stay apart from sales. |
| 5 | Prepaid session packages | Cash up front and repeat visits. |
| 6 | Memberships | Same reason; reuse the package ledger. |
| 7 | Client card: history, notes, allergies, patch test, colour formula | Safety, and the next visit matches the last. |
| 8 | Shifts, days off and leave on the calendar | Stops bookings for people who are away. |
| 9 | Processing and buffer time | Stylists can use colour waiting time without clashes. |
| 10 | Walk-in queue with tokens, and floor board | India-first salons take many walk-ins (my assumption). |
| 11 | Reminder and follow-up list over `wa.me` | Fewer no-shows, with no server or send cost. |
| 12 | Stock ledger, purchases and stock count | Today a quantity can change with no history. |
| 13 | More reports with CSV export | Owner and accountant need files. |
| 14 | Stylist phone view on salon Wi-Fi | Saves trips to the desk. |
| 15 | Gift vouchers | Found in all 10; cheap once balance ledgers exist. |

Next after these: chairs and rooms, back-bar use, deposits, attendance, consent forms, online booking.

## 6. Not confirmed

| Item | What is missing |
|---|---|
| What Indian salon owners need most | No interviews or survey. Visit 5 to 10 salons before fixing the order above. |
| India tax rules for packages, vouchers, memberships, tips | Not researched. Ask an accountant before building 4, 5, 6 and 15. |
| Offline use in other products | No official statement either way, apart from cloud wording. |
| Depth of each competitor feature | Names on pages only; no trials. |

[fr-p]: https://www.fresha.com/pricing
[fr-3]: https://schedulingkit.com/reviews/fresha-review
[fr-s]: https://www.fresha.com/for-business/features/scheduling
[fr-pos]: https://www.fresha.com/for-business/features/point-of-sale
[fr-f]: https://www.fresha.com/for-business/features
[fr-app]: https://www.fresha.com/for-business
[fr-reg]: https://www.fresha.com/help-center/knowledge-base/sales/104061-manage-your-register
[fr-pc]: https://www.fresha.com/help-center/knowledge-base/sales/104057-set-up-your-register
[va-p]: https://www.vagaro.com/pro/pricing
[va-cal]: https://www.vagaro.com/pro/calendar
[va-ob]: https://www.vagaro.com/pro/online-booking
[va-pay]: https://www.vagaro.com/pro/payroll
[va-inv]: https://www.vagaro.com/pro/inventory
[va-f]: https://www.vagaro.com/pro/forms
[va-s]: https://www.vagaro.com/pro/salon-software
[ze-p]: https://www.zenoti.com/pricing
[ze-h]: https://www.zenoti.com/salon-management-software/hair-salon-software
[ze-k]: https://www.zenoti.com/platform/kiosk-management
[ze-f]: https://www.zenoti.com/platform/forms-and-charting
[ze-w]: https://www.zenoti.com/platform/waitlist-management
[ze-pr]: https://www.zenoti.com/platform/payroll-and-tipping
[ze-i]: https://www.zenoti.com/platform/inventory
[ze-pay]: https://www.zenoti.com/platform/zenoti-payments
[ph-p]: https://www.phorest.com/us/pricing/
[ph-f]: https://www.phorest.com/us/features/
[ph-ob]: https://www.phorest.com/us/features/online-booking/
[ph-mem]: https://www.phorest.com/us/features/memberships/
[ph-gc]: https://www.phorest.com/us/features/online-gift-cards/
[ph-loy]: https://www.phorest.com/us/features/salon-loyalty-program-software/
[ph-ros]: https://www.phorest.com/us/features/salon-rostering-software/
[ph-tip]: https://www.phorest.com/us/features/cashless-tipping/
[ph-inv]: https://www.phorest.com/us/features/salon-inventory-software/
[ph-forms]: https://www.phorest.com/us/features/digital-consultation-forms/
[ph-mkt]: https://www.phorest.com/us/features/salon-marketing-software/
[ph-rem]: https://www.phorest.com/us/features/automated-sms-email/
[ph-rep]: https://www.phorest.com/us/features/salon-accounting-software/
[ph-app]: https://www.phorest.com/us/features/salon-management-app/
[ph-ci]: https://www.phorest.com/us/features/self-checkin-app/
[ph-walk]: https://support.phorest.com/hc/en-us/articles/360016408499-How-do-I-process-a-walk-in-sale
[ph-room]: https://support.phorest.com/hc/en-us/articles/360020824979-How-do-I-add-a-new-Room-or-Machine
[ph-gap]: https://support.phorest.com/hc/en-us/articles/10407568273810-How-do-I-automatically-create-a-gap-for-development-time-between-two-services
[ph-rec]: https://support.phorest.com/hc/en-us/articles/360016476419-How-do-I-create-a-repeat-appointment
[ph-dep]: https://support.phorest.com/hc/en-us/articles/360016257900-How-do-I-add-a-deposit-to-a-client-s-appointment
[ph-pkg]: https://support.phorest.com/hc/en-us/articles/360016348400-How-do-I-add-a-new-Course-Series-of-services
[ph-off]: https://support.phorest.com/hc/en-us/articles/360017376560-How-do-I-schedule-time-off-for-a-Staff-Member
[ph-bb]: https://support.phorest.com/hc/en-us/articles/17328033712658-How-do-I-deduct-professional-products-in-PhorestGo
[ph-po]: https://support.phorest.com/hc/en-us/articles/360017605399-How-do-I-create-an-order-of-products-to-send-to-my-supplier
[ph-cash]: https://support.phorest.com/hc/en-us/articles/360017503060-How-do-I-cash-up-at-the-end-of-each-day
[ph-acc]: https://phorest.helpjuice.com/understanding-access-levels
[bo-p]: https://www.joinblvd.com/pricing
[bo-s]: https://www.joinblvd.com/salon-software
[bo-sch]: https://www.joinblvd.com/features/scheduling
[bo-ob]: https://www.joinblvd.com/features/self-booking
[bo-mem]: https://www.joinblvd.com/features/members-and-packages
[bo-loy]: https://www.joinblvd.com/features/loyalty-and-offers
[bo-pay]: https://www.joinblvd.com/features/payments
[bo-forms]: https://www.joinblvd.com/features/forms
[bo-cl]: https://www.joinblvd.com/features/client-management
[bo-mkt]: https://www.joinblvd.com/features/marketing
[bo-msg]: https://www.joinblvd.com/features/messages
[bo-rep]: https://www.joinblvd.com/features/reporting
[bo-com]: https://support.boulevard.io/en/articles/5941415-commission-and-compensation
[bo-shift]: https://support.boulevard.io/en/articles/5941438-schedule-publishing-and-editing-staff-shifts
[bo-clock]: https://support.boulevard.io/en/articles/5941378-time-clock-and-timecards
[bo-cash]: https://support.boulevard.io/en/articles/5941486-cash-register-general-use
[bo-sup]: https://support.boulevard.io/en/articles/5941370-suppliers
[sq-p]: https://squareup.com/us/en/appointments/pricing
[sq-gc]: https://squareup.com/us/en/gift-cards
[sq-sh]: https://squareup.com/us/en/staff/shifts
[sq-staff]: https://squareup.com/help/us/en/topic/staff-and-payroll
[sq-inv]: https://squareup.com/help/us/en/topic/items-and-inventory
[gg-p]: https://glossgenius.com/pricing
[gg-f]: https://glossgenius.com/features
[gg-w]: https://glossgenius.com/waitlist
[gg-cal]: https://glossgenius.com/calendar-scheduling-app
[gg-pos]: https://glossgenius.com/point-of-sale
[gg-inv]: https://glossgenius.com/salon-inventory-management
[gg-ch]: https://glossgenius.com/charting
[gg-perm]: https://glossgenius.com/blog/multi-user-salon-booking-software-your-team-will-love
[mm-new]: https://www.mangomint.com/blog/everything-you-get-with-our-new-pricing-plan/
[mm-sch]: https://www.mangomint.com/features/scheduling/
[mm-mem]: https://www.mangomint.com/features/memberships-and-packages/
[mm-staff]: https://www.mangomint.com/features/staff-management/
[mm-ret]: https://www.mangomint.com/features/retail-and-inventory/
[mm-loc]: https://www.mangomint.com/features/multi-location/
[mm-app]: https://www.mangomint.com/features/mobile-apps/
[mm-vwr]: https://www.mangomint.com/features/virtual-waiting-room/
[mm-res]: https://www.mangomint.com/learn/understanding-resources-and-resource-groups/
[mm-proc]: https://www.mangomint.com/learn/processing-finishing-and-buffer-times/
[mm-rec]: https://www.mangomint.com/learn/repeating-appointments/
[mm-com]: https://www.mangomint.com/learn/service-and-product-commission/
[mm-hrs]: https://www.mangomint.com/learn/staff-member-work-hours/
[mm-off]: https://www.mangomint.com/learn/set-a-day-off-for-a-staff-member/
[mm-bb]: https://www.mangomint.com/learn/help-articles/services/product-usage/
[mm-fd]: https://www.mangomint.com/learn/front-desk-display-vs-direct-connection/
[mm-ci]: https://www.mangomint.com/learn/client-self-check-in/
[mm-dep]: https://www.mangomint.com/learn/help-articles/payments/deposits/
[mm-ob]: https://www.mangomint.com/learn/help-articles/online-booking/
[mm-pkg]: https://www.mangomint.com/learn/help-articles/packages/
[mm-gc]: https://www.mangomint.com/learn/help-articles/giftcards/
[mm-tip]: https://www.mangomint.com/learn/help-articles/sales-and-checkout/tips-gratuity/
[mm-clock]: https://www.mangomint.com/learn/help-articles/staff-members/time-clock/
[mm-po]: https://www.mangomint.com/learn/help-articles/products-and-inventory/purchase-orders/
[mm-forms]: https://www.mangomint.com/learn/help-articles/forms-and-charting/
[mm-mkt]: https://www.mangomint.com/learn/help-articles/campaigns/
[mm-cash]: https://www.mangomint.com/learn/help-articles/payments/cash-drawer/
[mm-rep]: https://www.mangomint.com/learn/help-articles/reports/
[di]: https://dingg.app/in
[di-barb]: https://dingg.app/in/business/barbershop-software
[di-ob]: https://dingg.app/in/features/salon-online-booking-system
[di-mem]: https://dingg.app/in/features/salon-membership-software
[di-gc]: https://dingg.app/in/features/beauty-salon-gift-cards
[di-loy]: https://dingg.app/in/features/salon-loyalty-program
[di-st]: https://dingg.app/in/features/salon-staff-management-software
[di-inv]: https://dingg.app/in/features/salon-inventory-management-software
[di-forms]: https://dingg.app/in/features/salon-consent-forms
[di-mkt]: https://dingg.app/in/features/salon-marketing-software
[di-wa]: https://dingg.app/in/features/whatsapp-for-salons
[di-rep]: https://dingg.app/in/features/salon-reporting-software
[di-br]: https://dingg.app/in/features/salon-chain-management-software
[di-app]: https://dingg.app/in/salon-booking-app-for-stylists
[di-3]: https://www.indiamart.com/proddetail/dingg-salon-spa-beauty-clinic-software-2852929807291.html
[mi-h]: https://www.miosalon.com
[mi-p]: https://www.miosalon.com/pricing
[mi-s]: https://www.miosalon.com/features/schedule-appointment
[mi-ob]: https://www.miosalon.com/features/online-booking
[mi-pos]: https://www.miosalon.com/features/point-of-sale
[mi-spa]: https://www.miosalon.com/spa-software
[mi-hair]: https://www.miosalon.com/hair-salon-software
[mi-roles]: https://support.miosalon.com/support/solutions/articles/19000174169-roles-and-permissions
[mi-3]: https://appadvisor.in/software/miosalon-pro
[mi-4]: https://www.softwareadvice.com/salon/miosalon-profile/
[bk-team]: https://biz.booksy.com/en-gb/features/team-management
[mb-team]: https://www.mindbodyonline.com/en-gb/business/staff-management
[amz]: https://www.amazon.com/clp/B0015UVK7G
[incue]: https://incue.in/
[etoken]: https://etokensolution.com/
