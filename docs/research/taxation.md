# Taxes and legal rules for salon billing

Checked on 31 December 2026. **This is not tax or legal advice.** An accountant must confirm it (see section 5).

| Mark | Meaning |
| --- | --- |
| **[O]** | Official text that I opened and read |
| **[Os]** | Official page, but I saw only a search summary of it |
| **[S]** | Secondary source (firm, vendor or blog), mostly seen as a search summary |
| **[?]** | Not confirmed. Do not build on it without checking |

## 0. Fix these first (India)

| # | Problem | Where |
| --- | --- | --- |
| 1 | Bill numbers are 17 characters (`INV-YYYYMMDD-XXXX`). The limit is 16 (rule 46(b) [O][rules]). `INV-YYMMDD-XXXX` is 15 | `main/services/store-context.ts` |
| 2 | "Composition" can be chosen, but nothing reads it. GST is still charged. A composition dealer must not collect tax [O][comp] | `TaxTab.tsx`; `tax_scheme` is only saved in `routes/settings.ts` |
| 3 | With no active pack, every taxed item of a salon is 5%, including retail at 18%. The item's own rate is ignored | `main/services/tax.ts:23-26, 70-76` |
| 4 | A customer with a GSTIN from another state gets IGST on salon services. Beauty treatment is supplied where it is performed (IGST s.12(4) [Os][igst12]) | `tax-engine.ts:197-205`, IGST rules in `packs/in.json` |
| 5 | The receipt is not a full tax invoice: no HSN/SAC, title, taxable value or customer details | `main/printers/receipt.ts` |
| 6 | The pack adds tax on top of prices. Packed retail goods have an MRP that already includes all taxes, and may not be sold above it [S][mrp] | `packs/in.json` (`inclusivePricingDefault: false`) |
| 7 | The seeded shampoo falls to 18% until someone assigns the 5% category | `main/db.ts` seed, `packs/in.json` |

## 1. India, as of end 2026

### 1.1 Services

| Topic | Rule | Source |
| --- | --- | --- |
| Rate | Salons, barbers, health clubs, fitness, yoga and similar: **5% without input tax credit (ITC)**, from 22 September 2025. Before that, 18% | [O][faq] Q72 |
| Is 5% optional? | No. CBIC is reported to say a salon cannot choose 18% with ITC. I did not read the notification itself | [S][mand] |
| SAC | Group 99972: 999721 hair and barber, 999722 cosmetic, manicure, pedicure, 999723 physical well-being, 999729 other beauty | [S][sac] |
| Place of supply | Where the service is performed | [Os][igst12] |

### 1.2 Retail products (HSN at 4 digits)

From the West Bengal tax department's compilation of the rate notification, amended to 31 March 2026 [O][chart]. It says the notification itself is the authority.

| HSN | Item | Rate |
| --- | --- | --- |
| 3303 | Perfumes, toilet water | 18% |
| 3304 | Talcum powder, face powder | 5% |
| 3304 | Skin care, make-up, sunscreen, manicure and pedicure preparations (kajal, kumkum, bindi, sindur, alta are carved out) | 18% |
| 3305 | Hair oil, shampoo | 5% |
| 3305 | Other hair preparations (mehendi paste in cones is carved out) | 18% |
| 3306 | Toothpaste, tooth powder, dental floss | 5% |
| 3307 | Shaving cream, shaving lotion, aftershave lotion | 5% |
| 3307 | Other shaving items, deodorants, bath preparations, hair removers, other cosmetics | 18% |
| 3301 | Essential oils | 18% |
| 3401 | Toilet soap bars and cakes | 5% |
| 3401 | Liquid or cream skin wash | 18% |

I did not read the rate lines for the carved-out items (kajal, mehendi and so on).

### 1.3 Registration, composition, numbering codes

| Topic | Rule | Source |
| --- | --- | --- |
| Registration (services) | Above ₹20 lakh a year. ₹10 lakh in Manipur, Mizoram, Nagaland, Tripura | [S][reg] |
| Composition for services | Turnover up to ₹50 lakh last year. 6% (3+3) | [O][comp] |
| Composition limits | No tax collected, no ITC, no inter-state supply. Bill of supply with "Composition Taxable Person not eligible to collect tax on supplies" at the top, and a sign at the premises | [O][comp] |
| Composition eligibility | It is for those not eligible for the goods scheme. A salon that also sells products should ask which applies | [O][comp] |
| HSN/SAC digits, turnover up to ₹5 crore | 4 digits to registered buyers; may be left out on bills to unregistered buyers (Notification 78/2020) | [S][hsn] |
| HSN/SAC digits, above ₹5 crore | 6 digits on all invoices. One source says 5 | [S][hsn] |

### 1.4 When tax is due

| Case | Treatment | Source |
| --- | --- | --- |
| Advance for a service | Tax is due on receipt, on the amount received. Issue a receipt voucher | s.13 [S][adv]; rule 50 [O][rules] |
| Advance, rate not known yet | Pay at 18%. Nature of supply not known: treat as inter-state | [O][rules] rule 50 |
| Advance refunded, no supply | Refund voucher | [O][rules] rule 51 |
| Gift voucher sold | Not a supply. Tax applies when it is used | [O][circ] para 3.7 |
| Gift voucher never used | No GST on the leftover | [O][circ] para 6 |
| Prepaid package for named services | Likely an advance, so taxed when paid. **Accountant must confirm** whether it could be a voucher instead | [?] |
| Membership fee (for discounts or priority) | Likely a service sold on the day. Rate and SAC: confirm | [?] |
| Refundable security deposit, no-show fee | Confirm | [?] |
| Loyalty points used | Discount or payment? This changes the taxable value | [?] |
| Tips | A voluntary tip paid to staff is usually treated as outside the sale. I found **no official India source**. A compulsory service charge is part of the price | [?] |

### 1.5 Invoice, rounding, e-invoice, credit notes

| Topic | Rule | Source |
| --- | --- | --- |
| Tax invoice must show | Supplier name, address, GSTIN; serial number (max 16, unique per financial year); date; customer GSTIN if any; HSN/SAC; description; quantity and unit for goods; total; taxable value after discount; CGST/SGST/IGST rate and amount; place of supply if inter-state; reverse charge yes/no; signature | rule 46 [O][rules] |
| Unregistered customer | Name, address and state needed when taxable value is ₹50,000 or more, or on request | rule 46(e),(f) |
| Small sales | If the buyer is unregistered and wants no invoice, one consolidated invoice a day is possible. The Act sets a value limit that I did not check | rule 46 proviso |
| Taxable and exempt together | One "invoice-cum-bill of supply" is allowed | rule 46A |
| Copies and timing | Services: two copies. Issue within 30 days of the service | rules 47, 48 [O][rules] |
| Records | Separate account of advances. Keep a log of every entry edited or deleted | rule 56(3),(8) [O][rules] |
| Inclusive prices | Allowed in practice; MRP goods are always inclusive | [S][mrp] |
| Rounding | Amounts payable under the Act: 50 paise or more goes up, less is dropped | s.170 [S][r170] |
| E-invoice (IRN) | Turnover above ₹5 crore, for B2B, exports and SEZ, with their credit notes. Not B2C | [S][einv] |
| B2C dynamic QR | Turnover above ₹500 crore | [S][einv] |
| Credit note | Used when the amount or tax goes down. Must show its own serial number, the original invoice number and date, value, rate and tax | rule 53 [O][rules] |
| Credit note deadline | Report by 30 November after the financial year, or the annual return date if earlier | s.34 [S][cn] |
| Post-sale discounts | Rules changed from 1 November 2026 (Finance Act 2026) | [S][cn] |

The rules PDF I read is an older CBIC consolidation. Check later amendments. I could not open the CGST Act itself.

### 1.6 The India pack compared (`main/tax-packs/packs/in.json` 1.0.0)

**Matches:** 5% services split 2.5 + 2.5; 5% and 18% product categories; shampoo, hair oil, talc, face powder, shaving cream, soap bars at 5%; not used when unregistered; whole-rupee total.

**Mismatches and gaps:** besides section 0:

| Gap | Detail |
| --- | --- |
| 5% label and notes | Miss aftershave lotion, toothpaste, tooth powder and dental floss |
| 18% note | Does not say that mehendi cones, kajal, kumkum and similar are carved out. No category for them |
| No HSN/SAC | The pack and `products` table have no code field |
| Receipt GSTIN | Printed only when `bill_show_gstn` is on |
| Invoice title | No "Tax Invoice" or "Bill of Supply", even when unregistered or composition |
| Signature, place of supply, reverse charge | Not on the receipt |
| Customer | `ReceiptInput` has no customer, so no name, address or GSTIN |
| Pack is opt-in | Without activating it, finding 3 applies. That path also ignores `tax_registered` |
| Manual setup | Lets a user set other service rates. Warn that 5% is fixed |
| Records | I found no table in `main/db.ts` that logs edits or cancelled items with old values (rule 56(8)) |

## 2. Other countries

### 2.1 Key points

| Country | Pack today | Key points for salons |
| --- | --- | --- |
| United States | 0% (community) | Sales tax is state and local. Retail is usually taxed. Services mostly not, but some states tax them (Hawaii, New Mexico, South Dakota, Washington are named) [S][us]. A tip is voluntary and set by the customer; a mandatory service charge is not a tip and is wages [Os: IRS page read by a helper][irs] |
| United Kingdom | VAT 20% inclusive | Registration above £90,000 [S][ukreg]. Most deposits create a tax point when received [Os][uk700]. Vouchers: rules changed 2019; single-purpose ones are taxed at sale [Os][ukv]. All tips must go to workers without deductions [Os][uktips]. VAT on tips [?] |
| UAE | **No pack** (no `ae.json`) | Voucher sale is generally not a supply unless sold above face value [Os][aelaw]. E-invoicing: revenue of AED 50 million or more from 1 January 2027, others 1 July 2027 [S][aee]. Whether B2C is left out [?] |
| Saudi Arabia | VAT 15% inclusive | E-invoicing in waves. Simplified (B2C) invoices are reported within 24 hours. Wave 25 (over SAR 187,500) integrates by 1 February 2027 [S][sawave]. Software must not allow anonymous access, counter reset, or deleting or changing invoices [Os][zatca] |
| Australia | GST 10% inclusive | Face-value voucher: GST at redemption [Os][ato]. Tax invoice needed above A$82.50 if asked [S][au]. Voluntary tips passed to staff carry no GST (seen on a not-for-profit page) [Os][atotip]. Registration A$75,000 [S][au] |
| Canada | **No pack** | Small supplier limit C$30,000 [Os][cra]. Gift certificate: no GST/HST at sale [Os][cagc]. Deposit: taxed when applied or forfeited [Os][cadep]. Rates differ by province |
| Germany | MwSt 19% inclusive | See 2.2 |
| France | TVA 20% inclusive | See 2.2 |
| Singapore | GST 9% inclusive | Simplified invoice up to S$1,000 [Os][iras]. A part-payment deposit is taxed on receipt; a refundable security deposit is not [Os][irastos]. Voucher and InvoiceNow rules for salons [?] |
| South Africa | VAT 15% inclusive | Compulsory registration above R2.3 million from 1 April 2026 (was R1 million) [Os][sars]. Voucher and abridged invoice rules [?] |
| Brazil | **No pack** | Services need NFS-e (service e-invoice); products need NFC-e or NF-e. The "partner salon" law splits revenue between salon and professional. New IBS/CBS taxes are phasing in [S][br] |

Pack rates for Germany, France and the others are the pack's own. I did not re-verify those rates.

### 2.2 Fiscal or certified cash register software

**FloSalon should not claim legal support in these.**

| Country | Requirement | Source |
| --- | --- | --- |
| France | VAT-registered users need a certificate from an accredited body **or** a publisher's attestation in their name (restored 21 February 2026). Fine €7,500 per system | [Os][bofip] |
| Germany | An electronic till needs a certified security device (TSE), must give a receipt per sale and be reported to the tax office | [O][ao146a] (read by a helper) |
| Germany, new | A duty to have an electronic till (revenue above €100,000, from 2028). Sources disagree on whether the law is final | [S][dekasse] |
| Saudi Arabia | E-invoicing solution rules and integration with ZATCA | [Os][zatca] |
| Brazil | Fiscal documents must be issued through government-authorised channels | [S][br] |
| Spain, Italy, Portugal | Certified or regulated billing software. Spain's dates conflict | [S][eu] |

| Country | Status |
| --- | --- |
| UK, US, UAE, Australia, Singapore, South Africa | I did not search each for a till certification duty. Do not read silence as "none" |
| Canada (Quebec) | Certified sales recording applies to restaurants and others; salons were not named [S][qc] |
| Austria and other bundled packs (for example Vietnam, Turkey, Kenya, Egypt) | Not checked. Several countries have e-invoice systems |

Safe wording everywhere: "Calculates tax with rates you can check. Not certified fiscal software." `docs/store-listing.md:64` already says rates are only a starting point.

## 3. Client data

| Topic | India (DPDP) | EU / UK (GDPR) |
| --- | --- | --- |
| In force? | Rules notified November 2025. Most duties start May 2027 (13 or 14 May, sources differ) [S][dpdp] | Yes |
| Consent | Notice plus clear consent; you must be able to show it [S][dpdp] | Freely given, specific, informed, clear, and provable [S][gdpr9] |
| Health (allergies, skin) | I found no separate health class [?] | Special category. A salon will usually need **explicit consent** [Os][gdpr9o] (applying it to salons is my reading) |
| Children | Under 18 needs verifiable parental consent [S][dpdp] | Age rules differ by country [?] |
| Deletion | Erase when consent is withdrawn or purpose ends, unless law needs the record [S][dpdpe] | Right to erasure, except where a law requires keeping it (Art. 17(3)(b)) [Os][art17] |
| Penalties | Up to ₹250 crore [Os][pib] | Not researched |
| Marketing messages | TRAI rules separate promotional from service messages and need consent records [S][trai] | UK: soft opt-in only for your own customers, similar services, with opt-out at collection and in every message [Os][ico] |
| Photos | Treat as personal data; ask separately for use in marketing [?] | Same [?] |

WhatsApp's own opt-in policy: I did not confirm it.

| FloSalon today | Gap |
| --- | --- |
| Customer has free-text `notes`; no allergy field (`main/db.ts`) | Health notes need a marked field, explicit consent with date, and limited roles |
| No consent fields | Separate consent for service messages, marketing and photos; withdrawal |
| `DELETE /api/customers/:id` removes the row (`routes/customers.ts`) | Appointments keep `customer_name` and `customer_phone`; loyalty rows stay; it refuses if there was an order in 30 days. Anonymise, and keep tax invoices |
| No photo feature | Design consent and deletion first |

## 4. What the tax engine must do for new features

| Feature | Today? | What exists | What is missing |
| --- | --- | --- | --- |
| Deposits / advances | No | Part payments on a bill (`routes/bills.ts:71-135`) | Money taken before an order; tax on that amount; receipt and refund vouchers; set-off on the final invoice without taxing twice; per-country tax point |
| Packages | No | Line tax and snapshot (`tax-engine.ts`, `order-totals.ts`) | Advance or voucher choice; split price over services; balance of sessions; redemption at zero due; expiry; refunds |
| Memberships | No | A product line can be sold | Own tax category; validity; member discounts applied before tax; renewals |
| Gift cards | No | Loyalty wallet as a payment (`bills.ts:95-118`); I found no code that adds credit | Sell with no tax (India, Canada, Australia face value); tax at redemption; country rule for tax at sale (UK single-purpose, UAE and Singapore differ); breakage |
| Tips | No | Cash overpayment is returned as change | Separate amount outside tax and sales; staff allocation; taxable service charge as a different line; all-to-worker report (UK) |
| Split payments | Yes | Many payments per bill (`bills.ts:104-121`) | Nothing for tax |
| Split bills (two payers) | No | One bill per order (`bills.ts:49-50`) | Lines or shares per bill, own numbers, rounding that adds up |
| Refunds / credit notes | No | Cancel only when nothing is paid (`routes/orders.ts:110-116`) | Credit note with own series, link to invoice, reverse tax from the stored snapshot (not today's rate), stock return, reports |
| Commission before tax | Partly | `tax_snapshot.line.taxableBase` per item, after the bill discount (`order-totals.ts`) | A commission rule and report. Without a pack, the bill discount is not stored per item |
| Commission after tax | Partly | `order_items.total`, `performed_by_user_id` | `total` is before the bill discount. Use base + tax from the snapshot. Exclude tips |
| HSN/SAC and invoice type | No | `products.tax_category_id` | Code field, document title, separate series per document type |
| Composition / bill of supply | No | Setting only | Charge no tax, print the required words, block IGST |

## 5. An accountant must confirm

1. 5% without ITC applies to every service you sell, and how ITC on retail stock is split when services carry none.
2. The HSN and rate of each product you stock, including mehendi, kajal and imported brands.
3. Whether registration is needed, and regular or composition (including when you sell products).
4. Packages, memberships, deposits, no-show fees: advance, voucher or other; and when to pay tax.
5. Loyalty points: discount or payment.
6. Tips and service charges.
7. Whether tax is added to MRP goods, or taken out of the MRP.
8. Invoice format, signature, number series, HSN digits, the daily consolidated invoice.
9. Credit note handling after the November 2026 change.
10. For each other country you sell in: rate, registration, voucher and deposit timing, and till or e-invoice duties.
11. Data retention periods against deletion requests.

[faq]: https://gstcouncil.gov.in/sites/default/files/2025-09/faq.pdf
[mand]: https://a2ztaxcorp.net/?p=16513
[sac]: https://findgst.in/saclist/9997
[igst12]: https://taxinformation.cbic.gov.in/content/html/tax_repository/gst/acts/2017_IGST_Act/active/chapterv/section12_v1.00.html
[chart]: https://comtax.wb.gov.in/GST/GST_PPU/CONSOLIDATED%20GST%20RATE%20CHART%20OF%20GOODS_20260416.pdf
[rules]: https://cbic-gst.gov.in/pdf/CGST-Rules-2017-Part-A-Rules.pdf
[comp]: https://gstcouncil.gov.in/sites/default/files/e-version-gst-flyers/composition-levy-scheme.pdf
[circ]: https://gstcouncil.gov.in/sites/default/files/2025-01/circular-no-243-2024.pdf
[reg]: https://www.grantthornton.in/globalassets/1.-member-firms/india/assets/pdfs/gst-compliance/gst_compliance_booklet_december_2024.pdf
[hsn]: https://gstlearn.com/2020/10/15/central-tax-notification-782020-seeks-to-notify-the-number-of-hsn-digits-required-on-tax-invoice/
[adv]: https://finin2min.com/gst/cgst-act/sections/section-13.html
[mrp]: https://www.khaitanco.com/sites/default/files/2026-03/Legal%20Metrology%20%28Packaged%20Commodities%29%20Rules%202011.pdf
[r170]: https://www.knowyourgst.com/gstlaw/cgst-act/170-rounding-off-of-tax-etc-170/
[einv]: https://sschandak.com/insights/e-invoicing-gst-5-crore-limit-fy-2026-27-rules-penalty/
[cn]: https://taxguru.in/goods-and-service-tax/gst-discounts-1-november-2026-section-15-3-credit-notes-itc-reversal-cbic-circulars.html
[us]: https://nexusbystate.com/industry/beauty-salons
[irs]: https://www.irs.gov/businesses/small-businesses-self-employed/tip-recordkeeping-and-reporting
[ukreg]: https://accountingstack.co.uk/tax-hmrc/vat/vat-registration-threshold/
[uk700]: https://www.gov.uk/guidance/vat-guide-notice-700
[ukv]: https://www.gov.uk/guidance/find-out-about-changes-to-vat-legislation-on-face-value-vouchers-vat-information-sheet-0918
[uktips]: https://www.gov.uk/tips-at-work
[aelaw]: https://uaelegislation.gov.ae/en/legislations/1227/download
[aee]: https://www.hawksford.com/insights-and-guides/uae-e-invoicing
[sawave]: https://lawyersiddiqui.com/en/insights/e-invoicing-phase-2-integration-saudi-arabia
[zatca]: https://zatca.gov.sa/en/E-Invoicing/Introduction/Guidelines/Documents/E-Invoicing_Detailed__Guideline.pdf
[ato]: https://www.ato.gov.au/businesses-and-organisations/gst-excise-and-indirect-taxes/gst/in-detail/rules-for-specific-transactions/gst-and-vouchers
[atotip]: https://www.ato.gov.au/businesses-and-organisations/not-for-profit-organisations/your-organisation/in-detail/income-tax/mutuality-and-taxable-income-for-not-for-profits/other-issues/goods-and-services-tax
[au]: https://onebookplus.com.au/blog/tax-invoice-requirements-australia
[cra]: https://www.canada.ca/en/revenue-agency/services/tax/businesses/topics/gst-hst-businesses/when-register-charge.html
[cagc]: https://www.canada.ca/en/revenue-agency/services/forms-publications/publications/p-202/gift-certificates.html
[cadep]: https://www.canada.ca/en/revenue-agency/services/forms-publications/publications/g300-6-8/deposits-gst-300-6-8.html
[iras]: https://www.iras.gov.sg/taxes/goods-services-tax-(gst)/basics-of-gst/invoicing-price-display-and-record-keeping/invoicing-customers
[irastos]: https://www.iras.gov.sg/media/docs/default-source/uploadedfiles/pdf/gst-tos-rules.pdf?sfvrsn=14973190_0
[sars]: https://www.sars.gov.za/types-of-tax/value-added-tax/
[br]: https://clicknotas.com.br/nota-fiscal-salao-de-beleza-barbearia/
[bofip]: https://bofip.impots.gouv.fr/bofip/10691-PGP.html/identifiant=BOI-TVA-DECLA-30-10-30-20260325
[ao146a]: https://www.gesetze-im-internet.de/ao_1977/__146a.html
[dekasse]: https://www.nexi.de/de/insights/blog/2026/registrierkassenpflicht-2027-oder-2028-was-betriebe-jetzt-wissen-muessen
[eu]: https://www.fiskaly.com/blog/spain-fiscal-landscape-2026-verifactu-naticket-b2b-electronic-invoicing
[qc]: https://dddinvoices.com/learn/fiscalization-in-canada
[dpdp]: https://niyam.ai/blog/dpdp-rules-2025
[dpdpe]: https://cdn.jsdelivr.net/npm/bmad-plus@0.9.0/src/bmad-plus/packs/pack-shield/references/dpdpa/sections-reference.md
[pib]: https://static.pib.gov.in/WriteReadData/specificdocs/documents/2025/nov/doc20251117695301.pdf
[gdpr9]: https://gdpr-info.eu/art-9/
[gdpr9o]: https://www.legislation.gov.uk/eur/2016/679/article/9
[art17]: https://www.legislation.gov.uk/eur/2016/679/article/17
[ico]: https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/guidance-on-direct-marketing-using-electronic-mail/how-do-we-comply-with-the-pecr-electronic-mail-marketing-rules/
[trai]: https://www.trai.gov.in/sites/default/files/2026-05/CA_21052026.pdf
