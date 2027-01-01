# Build plan

Agreed order: these features first, then 1.0.0 and the app stores. Reasons and sources are in [docs/research](research/).

| Step | Contents |
| --- | --- |
| 0. Foundations | Signup options, network and role limits, India billing and tax |
| 1a. Scheduler and people | Full appointment manager; staff who are assigned work but never sign in; job titles; shifts and leave; processing and buffer time; chairs and rooms; walk-in queue and service board |
| 1b. Money and trust | Loyalty points fix; day close with expenses; refunds with credit notes; discount limits; audit log; commission and tips with a pay report; Assistant and Accountant roles; staff report in RevFlo |
| 2. Repeat visits | Client card (history, allergies, patch tests, colour formulas); prepaid packages; memberships; gift vouchers |
| 3. Daily running | Reminder and follow-up list; recurring appointments; waitlist ([design](design/daily-running.md)) |
| 4. Stock, reports and phones | Stock history, purchases and counts; CSV reports; stylist phone view on the salon network; salon name and words in RevFlo |
| Later | Waiting-area screen, customer display, deposits, attendance, consent forms, online booking, several branches |

The board and phone screens are designed for salon work, not adapted from FloCafe's kitchen and waiter screens. What is kept from FloCafe is proven logic: live updates, device pairing, permission checks and offline work.

An accountant has to confirm how packages, memberships, vouchers and tips are taxed before step 2 is released; see section 5 of [taxation.md](research/taxation.md).
