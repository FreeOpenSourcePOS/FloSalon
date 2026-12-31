# Scheduler and service screens: design

Written 2026-12-31. Covers roadmap step 1a, and designs the phone view (step 4) and waiting screen (later) so nothing blocks them.

Builds on the three step 0 branches (signup options, network access and read limits, India billing). Their work was uncommitted when this was written: **read the merged code first**.

Web facts come from vendor pages or search summaries of them. No trials. Vagaro and Booksy help centres refused page fetches, so their rows rest on search summaries. Everything without a source link is our design decision.

## 1. Names

| Product | Word for the person doing the work | Source |
|---|---|---|
| Fresha | team member | [help][fr-add] |
| Vagaro | service provider, employee | [help][va-types] |
| Zenoti | therapist, provider, employee | [help][ze-queue] |
| Phorest | staff member | [help][ph-remove] |
| Boulevard | service provider, professional | [help][bo-icons], [help][bo-cancel] |
| Mangomint | staff member, "Is service provider" | [help][mm-add] |
| Square | team member, bookable staff | [help][sq-staff] |
| GlossGenius | team member | [vendor page][gg-perm] |
| Booksy | staff member, "Staffer" | [help][bk-add], [help][bk-perm] |
| DINGG | stylist, artist | [vendor page][di-nail] |
| MioSalon | staff | [help][mi-staff] |

No official page read used "masseuse"; it is also gendered, so offer "Massage therapist" as a title.
| Where | Decision |
|---|---|
| Interface | **Staff** (the list), **Staff member** (one person) |
| Code | `staff`, `staff_id` |
| Job title | Free text per person. Suggestions: Stylist, Senior stylist, Barber, Beautician, Nail technician, Massage therapist, Spa therapist, Receptionist, Manager, plus titles already typed |
| Translation | "Staff" and "Staff member" are translated in all `frontend/src/lib/i18n/messages/*.json`. A chosen suggestion is saved as the text in the salon's language. Typed titles are never translated |
| Old words | "Stylist" labels become "Staff member". The receipt label becomes "Served by" (`main/printers/receipt-labels.json`) |

Columns `orders.stylist_id` and `order_items.performed_by_user_id` keep their names (reports, receipts and read limits use them). They now hold `staff.id`.

## 2. Staff without sign-in

Evidence: Fresha can add a member with "No access" and no invitation, and separately untick "Allow calendar bookings" ([help][fr-add]). MioSalon needs an email only for sign-in ([help][mi-staff]). Booksy's invitation is a separate option ([help][bk-add]).

Three separate things:
| Thing | Stored as | Meaning |
|---|---|---|
| Does services | `staff.does_services` | Has a calendar column, can be assigned lines, earns commission |
| Can sign in | a `users` row with the **same id**, `is_active = 1` | Has email or phone and password |
| Access role | `users.role` | What they may do after sign-in |

`staff` is the person. `users` is only the key to the door. The shared id keeps every existing "signed-in user = assigned staff" check working, and `auth.ts` stays as it is.

Role keys do not change now. `stylist` is shown as **Staff (own work)**, `cashier` as **Front desk**. Step 1b adds Assistant and Accountant and can rename then.

| Action | What happens |
|---|---|
| Add a person | Name is the only required field. Phone optional, may repeat |
| Give sign-in | Enter email or phone, password and role. Creates the `users` row with the staff id, or reactivates the old one |
| Remove sign-in | `users.is_active = 0`, `tokens_valid_after = now`. The row stays (tickets record who created them). Work and shifts are untouched |
| Mark as left | Set `staff.left_on`. If they have future lines, the dialog must choose: move to another person, or leave as "Needs a person". Removes sign-in, ends shifts. Hidden from pickers, kept in history and reports |
| Return | Clear `left_on`. Sign-in stays off until given again |
| Delete | Only for a person with no lines, tickets or events. Otherwise "Mark as left" |
| Last owner | An active owner sign-in must always exist (current rule) |

Phorest likewise archives, never deletes, after removing access and moving appointments ([help][ph-remove]).

**Services per person.** Phorest sets duration and price per person ([help][ph-dur]); DINGG advertises a named-artist price ([page][di-nail]). So:
- `staff.category_ids` (moved from users): empty means all services.
- `staff_services` rows override one service: offered yes or no, own price, own duration. Empty means use the service's.
- The server applies the price everywhere: booking, POS, tax preview. Never trust a price from a request.
- Existing bookings keep what they were booked with (Phorest does the same for durations).

**Migration.**
1. Create `staff` from every `users` row, same id. Copy name, phone, category_ids, is_active (inactive sets `left_on`).
2. `does_services = 1` if role is `stylist`, or the id appears in appointments or order lines.
3. All real sign-ins stay as they are. The owner can remove them one by one.
4. Demo staff from signup (`demo-staff-*`) lose their `users` row; `services/starting-data.ts` creates staff rows only from now on.
5. On every start and after restore or import: add missing `staff` rows for `users` rows.

## 3. Appointment manager

### 3.1 Model

One **visit** (table `appointments`) is one client on one business day. It has one or more **lines** (table `appointment_services`), one per service, each with its own staff member, start, times and resource. Boulevard and Square both put several providers in one appointment ([page][bo-sched], [page][sq-price]).

- Same start = at the same time. Next start = one after another.
- A new line starts when the previous one ends. "At the same time" sets the previous line's start.
- **Any available:** on save, assign the free, able person with the fewest booked minutes that day (ties: name). `requested = 0`; a named choice is `requested = 1` and shows "R" (Phorest marks requested staff, [help][ph-req]).

### 3.2 Time blocks

Boulevard uses duration, processing, finishing and transition blocks; staff are free during processing but not finishing ([help][bo-time]). We copy that:

| Block | Staff | Client | Chair, room, machine |
|---|---|---|---|
| Active (duration) | busy | busy | busy |
| Processing (colour develops) | **free** | busy | busy |
| Finishing | busy | busy | busy |
| Clean-up (buffer) | busy | free | busy |

Set per service, copied onto the line, editable on the line. All default 0. Block ends may touch.

### 3.3 Resources
Fresha blocks a booked resource and allows capacity above one ([help][fr-res]); Phorest and Square also book rooms and equipment ([help][ph-plan], [page][sq-price]).
A resource has a name, kind (chair, room, machine), group name ("Facial room"), and capacity. A service may name one group; a line gets the first free resource of it. Services without a group need none. First version: one resource per line.

### 3.4 Working time

| Item | Rule |
|---|---|
| Opening hours | Per weekday, may be closed. Default 09:00 to 21:00 every day |
| Shifts | Weekly pattern per person, with breaks. A dated change replaces that day (hours or "off") |
| **No pattern set** | Person counts as available during opening hours. A small salon needs no setup |
| Leave | Whole or part days, with reason |
| Break, blocked time | One-off block on a person or resource |
| Closed day | Whole salon, one date or range |

Adding leave, a closed day or a shift change over existing bookings **saves and never moves or cancels them**. It lists them; each shows a red "Needs attention" mark until moved.

### 3.5 Clash rules

Checked inside the saving transaction. **Warn**: anyone with `appointments.manage` may press "Book anyway". **Override**: needs `appointments.override` (owner, manager). **Never**: refused. Every use of Warn or Override is recorded with person and reason.

| Case | Result |
|---|---|
| Staff already busy | Warn |
| Only clean-up time overlaps | Warn |
| Outside shift or opening hours, or on a break | Warn |
| Same client already booked at that time | Warn |
| Blocked time | Warn |
| Staff on leave, salon closed | Override |
| Resource at full capacity, or out of use | Override |
| Staff does not do this service | Override |
| Staff has left or does no services | Never |
| Time skipped by daylight saving | Never |
| Change to a paid line, cancelled visit or no-show | Never (rebook, or use "Book again") |
| Start in the past | Allowed, with a note "in the past" (desk records late entries) |

GlossGenius also warns staff and allows overlap ([help][gg-double]; search summary only).

### 3.6 Statuses
Fresha shows Booked, Confirmed, Arrived, Started, Completed, No-show ([help][fr-status]); Boulevard shows Booked, Confirmed, Arrived, Active, Canceled, Final ([report][bo-report]).

Stored on the visit: `booked`, `confirmed`, `arrived` (shown "Waiting"), `in_service`, `done`, `cancelled`, `no_show`. **Paid is never stored**: a `done` visit shows "Ready to pay" or "Paid" from its bills.

| From | To | Who, condition |
|---|---|---|
| booked | confirmed, arrived, cancelled | desk (`arrived`: own staff too) |
| booked, confirmed | no_show | desk, only after start time ([Fresha][fr-noshow]) |
| confirmed | booked, arrived, cancelled | desk (`arrived`: own staff too) |
| booked, confirmed, arrived | in_service | a line is started |
| arrived | booked, cancelled | desk (undo, or client left) |
| in_service | done | all open lines done |
| in_service | arrived | undo of the only started line, within the same day |
| booked, confirmed, arrived | done | "Check out" without starting (quick desk use) |
| done | in_service | "Reopen", only while unpaid |
| cancelled, no_show | booked | "Book again", clash rules run again |
| in_service | cancelled, no_show | Never. Remove lines, or finish and fix the bill |

Each line is `pending`, `in_progress`, `done` or `removed`. Staff without `appointments.manage` may set arrived, start and done on their own lines only.

**Cancel** needs a reason: Client cancelled, Late cancel, Client left without service, Salon cancelled, Booked by mistake, Duplicate, Other (note required). **No-show** takes an optional note. Boulevard likewise separates client, late, no-show, staff and mistake ([help][bo-cancel]). Count no-shows and late cancels on the client.

**History.** Every create, move, staff change, status, override and removal writes a `visit_events` row with before and after. The visit panel lists it. A move stays the same record.

**Notes.** Visit note (staff see it, prints on slip) and the client note from the customer record (shown beside it, warning colour).

### 3.7 Views and actions

| View | Columns | Rows |
|---|---|---|
| Day by person (default) | Staff on shift or with work, plus "Needs a person" if used | 15-minute slots |
| Week | 7 days, one person (picker) or "All" as counts per day | time |
| By room | Resources | time |
| List | Table: time, client, services, staff, status | filter by date range, status, person |

- **Grid:** shows opening hours, stretched to fit any booking. Off-shift time grey, processing hatched, clean-up striped. Overlaps sit side by side.
- **Create:** click a slot (fills person and time) or "New appointment". Order: client (search by phone or name), services, person or Any, time. A line under each shows the price and end time.
- **Move:** drag a block to another time or person. Drag one line or, by the visit handle, the whole visit (keeps gaps). Drag the bottom edge to change active time. Snap 15 minutes (form allows any minute). Drop shows the clash dialog, then an "Undo" toast. Moving to another day uses the date picker. Fresha supports drag or quick actions ([page][fr-manage]).
- **Colours:** by status (default), person, or service category. Saved per device. Status is always also an icon or word.
- **Search:** name, phone, ticket number, token; all dates, newest first; opens the day with the visit selected.
- **Print:** day sheet (all or one person) as a browser print: time, client, services, note. No phone numbers unless ticked.

**Keyboard** (ignored while typing in a field): `D` `W` `R` `L` views, `T` today, `[` `]` previous and next, `N` new, `K` walk-in, `/` search, arrows move between slots and blocks, `Enter` open, `M` move mode (arrows move, `Enter` drops, `Esc` cancels), `+` `-` change length in move mode.

### 3.8 Time, daylight saving, past midnight

- All instants stored UTC. All screens show **store time**, whatever the device's zone.
- A skipped wall time is refused. A repeated one means the first; an unchanged saved time keeps its instant (current code).
- Durations are real minutes. The grid has 23 or 25 rows on change days. A shift starting in a skipped hour starts at the next real minute.
- Changing the store time zone keeps instants, so shown times shift. Warn with the count of future bookings first.
- **Past midnight:** the calendar day is the business day, set by "Business day starts at". A shift or opening time whose end is not after its start ends next day (18:00 to 02:00). Booking 01:00 on the Friday sheet saves Saturday's date and shows "after midnight".
- If closing time is later than the business day start, Settings warns and suggests a later start.
- A visit belongs to the business date of its first start, even if it runs over.

How other products treat past midnight and daylight saving: **not confirmed**.

## 4. From booking or walk-in to paid

```
Booked -> Confirmed -> Waiting -> In service -> Ready to pay -> Paid
Walk-in ----------------^   (token)
```

**Walk-in.** `K` or "Walk-in": name (default "Walk-in"), phone optional, services, person or Any. Creates a visit with status `arrived`, `source = walk_in`, and a **token**: 1, 2, 3 per business day. Its lines have no start until begun, so they block no calendar time. DINGG gives walk-ins tokens beside bookings ([page][di-nail]); Zenoti's queue estimates the wait ([help][ze-walk]).

- Queue order: token. A manager or desk may move one up (recorded).
- **Next for a free person:** first waiting client who requested them, else first whose next service they can do. Suggested, never forced.
- "Any" lines stay unassigned until Start. Suggestion: able, free, on shift, longest idle (Zenoti can assign by idle time, [help][ze-idle]).
- Estimated wait: simulate queue order over the able staff's booked and running work. Show "about N min", rounded to 5. Show nothing if nobody is able.
- A booked client's arrival does not take a token.
- Client leaves: cancel with "Client left". Token is not reused.

**Start.** On a line: needs a person and a free resource (clash rules apply). Sets actual start; a walk-in line takes it as its start. If it starts late, later lines of the same visit that have not started shift by the same delay; other people's visits never move, but turn amber.

**Done.** On a line. When all are done the visit is `done` and appears under Ready to pay. Unfinished lines at day end stay and show in a "Left open" list; nothing closes by itself.

### 4.1 Tickets and bills stay in step

A **ticket** (`orders`) is created at the first of: first Start, Check out, or "Add product". Arrival and waiting create none. All writes to lines go through one service (`services/visits.ts`) that updates visit and ticket in one transaction. Each line stores its `order_item_id`.

| Event | Result |
|---|---|
| Ticket created | Every non-removed line becomes an order line at its agreed price and person; order `in-service` if started |
| Add a service or product mid-visit | Added to the ticket (and a visit line for a service). Unpaid bill re-totals (existing `recalculateOrder`) |
| Change person | Both records change |
| Change service | Remove line, add line |
| Remove a line not started | `appointments.manage`, reason required |
| Remove a started or done line | `orders.item.cancel` (owner, manager) |
| Line removed or restored in Tickets screen | Visit line follows |
| Line added in Tickets screen | Gets a visit line if it is a service and the ticket has a visit |
| Ticket cancelled (no payment) | Lines unlinked; visit returns to its status from line states (`done` stays `done`). Next Start or Check out makes a new ticket |
| Cancel visit with an unpaid ticket | Ticket cancelled too (needs no extra permission if nothing started) |
| Cancel visit with payments | Refused |
| Part paid | Stage "Ready to pay (part paid)". New total may not fall below paid (existing) |
| Fully paid | Stage "Paid" once all lines are done; before that the board keeps the client In service |
| Add work after payment | New ticket for the new lines only; visit shows both |

`bills.ts` needs no new logic beyond sending a live event.

**One ticket for several people; groups and families.** "Add person" on a booking creates a second visit with the same `group_id` (own name, lines, staff). Mangomint books several clients in one group and checks out together or separately ([page][mm-wait], search summary). The group has a payer and a choice:
- **Separate tickets** (default).
- **One ticket:** all visits share one order; the customer on it is the payer; lines show each person's name.
The choice locks when any ticket exists in the group. First version has no split or merge of existing tickets. Cancelling one person removes only their lines. Each visit keeps its own status.

## 5. Screens

### 5.1 Service board (desk computer)

Used all day by front desk and owner to see who waits, who is busy, who is free, who must pay. Shows today only. Built from the salon's flow: clients and people, not food orders.

```
[+ Walk-in] [+ Appointment]                    Today  14:05
FREE NOW: Asha (till 15:00)   Ravi (next free)
WAITING (3)          | IN SERVICE (2)           | READY TO PAY (1)
#7 Meena    12 min   | Priya · Colour · Asha    | Arun      850
 Haircut · Any ~10m  |  processing 18m left     |  Haircut + beard
 [Start v]           |  [Done] [+ Add]          |  [Take payment]
14:15 Sara (booked)  | Dev · Massage · Room 2   |
 [Arrived]           |  42m, over by 5m         |
```

- Waiting: arrived visits by token or booked time, then bookings due in the next 60 minutes; late ones amber.
- In service: one card per visit, a row per line, time elapsed or left, "resting" during processing (the person shows as free).
- Ready to pay: amount, "Take payment" opens the existing ticket panel. Paid cards leave (count shown).
- Card menu: change person, add service or product, slip, note, cancel.

### 5.2 Staff phone view (later, step 4)

Used by a staff member between clients, on salon Wi-Fi. Needs sign-in and the owner's "Allow other devices" switch. Staff without sign-in do not use it.

```
My day · Asha                 Next free 15:00
NOW   Priya · Colour          [Done]
      Note: allergic to PPD
NEXT  15:00 Sara · Haircut    [Arrived] [Start]
16:30 Break
```

Shows own lines, client name, services, visit and client notes. Actions: arrived, start, done, add a service (if the owner allows), add note. No money, no other people's work, no client list. Phone numbers follow the read-limit branch's rules.

### 5.3 Service slip (optional print, off by default)
For staff who take no phone to the chair. Printed from a card, or on Start if switched on. Uses the receipt printer.

```
TOKEN 7                 14:05
Meena
1. Haircut          Ravi
2. Head massage     Asha   Room 2
Note: short at back
Ticket 0142
```

No prices, no phone number. Reprints say "Copy".

### 5.4 Waiting-area screen (later)

A TV for busy walk-in salons, paired by a revocable display token (FloCafe's customer display pattern).

```
NOW SERVING           NEXT
#5  Priya   Asha      #7  Meena   ~10 min
#6  Dev     Ravi      #8  Kiran   ~25 min
```

Token or first name (owner chooses), staff first name. Never phone, price, service or note.

### 5.5 Kept from FloCafe, and dropped

| Keep | Change or drop |
|---|---|
| WebSocket with first-message auth, client limit, heartbeat, token re-check (KDS) | No kitchen columns per item, no station routing |
| Revocable hashed display tokens (customer display) | Board is a desk page, not a separate server |
| Server-side permission and origin checks | No waiter "table" model: a salon works by person and time |
| Offline: everything local | No public list of staff names before sign-in |

## 6. Data, API, permissions, live updates

### 6.1 Migration
One migration, next free number after step 0. Signup options and network access **both use 5**, so the second to merge becomes 6 and this is likely **7**. Foreign keys are off during migrations, so tables can be rebuilt.

| Table | Columns |
|---|---|
| `staff` (new) | id, name, phone, job_title, does_services, category_ids, colour, sort_order, left_on, version, timestamps |
| `staff_services` (new) | staff_id, product_id, offered, price?, duration_minutes? |
| `resources` (new) | id, name, kind, group_name, capacity, is_active, sort_order, version |
| `opening_hours` (new) | weekday, opens, closes, closed (times `HH:MM`) |
| `shift_patterns` (new) | staff_id, weekday, starts, ends, breaks (JSON) |
| `shift_changes` (new) | staff_id, date, off, starts, ends, breaks |
| `time_blocks` (new) | id, kind (leave, break, blocked, closed), staff_id?, resource_id?, starts_at, ends_at, reason, created_by |
| `products` (add) | processing_minutes, finishing_minutes, cleanup_minutes, resource_group |
| `appointments` (rebuild) | keep existing; drop the unique order index; `staff_id` becomes nullable, no longer written; add business_date, source (booked, walk_in), token?, group_id?, arrived_at, cancel_reason, version, client_request_id (unique) |
| `appointment_groups` (new) | id, payer_customer_id?, one_ticket |
| `appointment_services` (rebuild) | id (text key), appointment_id, sort_order, product_id, name, price, staff_id?, requested, resource_id?, starts_at?, duration, processing, finishing, cleanup, status, started_at, done_at, order_item_id? |
| `visit_events` (new) | id, appointment_id, at, user_id, type, reason, data (JSON) |
| `display_tokens` (new, later) | id, name, hash, created_at, last_seen_at, revoked_at |

`appointments.starts_at` and `duration_minutes` stay as derived summaries of the lines. `appointments.order_id` is the current ticket; line links are the truth.

Old data: `completed` becomes `done`; each old service becomes a line with the visit's staff, starting one after another; match `order_item_id` by product in order; extra minutes go on the last line. Add new tables to database export and import (`routes/database.ts`).

### 6.2 API (all under `/api`)

| Method and path | Does | Permission |
|---|---|---|
| GET, POST `/staff`; GET, PUT, DELETE `/staff/:id` | People (limited fields without `staff.manage`) | list: signed in; write: `staff.manage` |
| PUT, DELETE `/staff/:id/signin` | Give, change, remove sign-in | `staff.manage` (owner accounts: `staff.privileged.manage`) |
| POST `/staff/:id/leave-salon` `{reassign_to}`; POST `/staff/:id/return` | Leaving and return | `staff.manage` |
| GET, PUT `/staff/:id/services` | Overrides | `staff.manage` |
| GET `/schedule?from&to` | Hours, shifts, blocks, resources | `appointments.use` |
| PUT `/schedule/hours`, `/schedule/staff/:id/week`, `/schedule/staff/:id/days/:date` | Working time | `schedule.manage` |
| POST, PUT, DELETE `/schedule/blocks`, `/schedule/resources` | Leave, blocks, rooms | `schedule.manage` |
| GET `/appointments?start_date&end_date&staff_id&status&q` | Visits with lines and stage | `appointments.use` (own only without manage) |
| POST `/appointments`, PUT `/appointments/:id` | Book, change. Body: client, `lines[]`, note, `version`, `override {reason}` | `appointments.manage` |
| POST `/appointments/check` | Clashes and free people, saves nothing | `appointments.manage` |
| POST `/appointments/walk-in` | With `client_request_id` | `appointments.manage` |
| PATCH `/appointments/:id/status` | With reason | per 3.6 |
| POST `/appointments/:id/lines/:lineId/start`, `/done`, `/undo` | Flow | manage, or own line |
| POST `/appointments/:id/lines`, DELETE `.../:lineId` | Add, remove mid-visit | per 4.1 |
| POST `/appointments/:id/checkout`, `/appointments/:id/products` | Make or extend ticket | `appointments.manage` |
| GET `/appointments/:id/events` | History | `appointments.manage` |
| GET `/board` | Today, grouped, with free people and wait times | `appointments.manage` |
| POST `/print/service-slip/:id` | Slip | `printers.print`, and can see the visit |

A clash answers 409 `{code:'clash', clashes:[{type, severity, line, with}]}`. A stale version answers 409 `{code:'stale', current}`.

### 6.3 Permissions (`shared/permissions.ts`)

| New | Roles |
|---|---|
| `appointments.override` | owner, manager |
| `schedule.manage` | owner, manager |

Existing keys keep their meaning, including the branch's `records.view-all` and `network.manage`. `services/visibility.ts` and the own-work filter must test **lines** (`staff_id` on any line), not `appointments.staff_id`.

### 6.4 Live updates

`GET /api/live` WebSocket (`ws` is already a dependency).
1. First message `{type:'auth', token}` within 5 s, else close.
2. Server sends only `{type:'changed', topics:['visits','tickets','schedule','staff'], business_date}`. **No data**, so nothing can leak. Screens refetch through the normal API, grouped within 300 ms.
3. Ping every 30 s; recheck the session every 60 s; at most 50 clients; same origin rules as the API; closes when network access is turned off (remote clients).
4. On reconnect refetch everything. While disconnected show "Not live" and poll every 30 s.

Services call `publish(topic)` after their transaction commits, including order, bill and payment routes.

### 6.5 Two people at once

- Visits, staff and resources carry `version`. An edit sends it; a mismatch returns the current record and the form says "Changed by someone else", showing theirs. Typed input is kept.
- Clash checks run inside the write transaction; the server has one SQLite writer, so two bookings cannot both pass.
- Start, done and arrived are repeatable: already in that state returns success.
- Tokens are taken inside the transaction; `client_request_id` stops double walk-ins.
- A drag on a changed block is refused and the block snaps back.

## 7. Work packages

**First version:** WP1 to WP9. **Later:** WP10, WP11, and online booking, recurring, waitlist, deposits, several resources per line, split and merge of tickets.

All schema, permissions, shared types, route registration and empty i18n namespaces go in WP1, so later packages do not touch the same files. Each package adds text only inside its own namespace (in all language files).

| WP | Contents and files | Tests that prove it | Needs |
|---|---|---|---|
| 1 Foundations | `main/db.ts`, `shared/{permissions,appointments,scheduling-types}.ts`, `routes/index.ts`, `routes/database.ts`, `frontend/src/lib/types.ts`, smallest changes to `services/{appointments,visibility}.ts` and `components/appointments/status.ts` for the new tables and `done`, namespaces `staff`, `schedule`, `calendar`, `board` | `migration.test`: old data keeps ids, times, tickets; status mapping; demo users removed; restore of an old backup. `import.test`: round trip | step 0 merged |
| 2 Scheduling rules (pure) | new `shared/scheduling.ts`: busy blocks, clashes, availability, shift resolution, wait estimate | new `scheduling.test`: every row of 3.2 and 3.5; no-pattern person; overnight shift; both daylight saving days; capacity | 1 (types) |
| 3 Staff and sign-in | `routes/staff.ts`, new `services/staff.ts`, `services/starting-data.ts`, staff name queries in `routes/{orders,reports}.ts`, `printers/{receipt,thermal}.ts`, `receipt-labels.json`, `app/(dashboard)/staff/`, staff price in `services/order-totals.ts`, staff picker in `app/(dashboard)/pos/`, `components/pos/` | `staff.test`: add without sign-in; give, remove, give again; leaving with future work; last owner; override price on POS and preview; old `reports.test` passes | 1 |
| 4 Working time setup | new `routes/schedule.ts`, `services/schedule.ts`, new `components/settings/ScheduleTab.tsx` and its line in the settings page, product form duration blocks (`app/(dashboard)/products/`, `routes/products.ts`) | `schedule.test`: hours, shifts, leave lists affected visits without moving them; permissions | 1 |
| 5 Booking API | `services/appointments.ts`, `routes/appointments.ts`, `services/visibility.ts` | `appointments.test`: multi-line in series and parallel, any available, clash severities and override, stale version, status table, reasons, events, own-only reads | 2 |
| 6 Calendar screen | `components/appointments/`, `app/(dashboard)/appointments/` | build and type check; `run` checklist: each view, drag, resize, keyboard, print, phone width does not break | 5 |
| 7 Visit flow and tickets | new `services/visits.ts`, `routes/visits.ts` (mounted by WP1 under `/api/appointments`), `services/{orders,order-totals}.ts`, `routes/{orders,order-items}.ts` | `visits.test`: every row of 4.1, walk-in tokens, group one ticket, paid then extra work | 3, 5 |
| 8 Live updates | new `services/live.ts`, `main/server.ts`, `routes/bills.ts`, `frontend/src/hooks/useLive.ts` | `live.test`: auth, limit, no data in messages, revoked session closes, network off | 1 |
| 9 Board and slip | new `routes/{board,print-slip}.ts`, `printers/slip.ts`, `app/(dashboard)/board/`, `components/board/`, `lib/navigation.ts`, `Sidebar.tsx` | `board.test`: grouping, free people, stages; slip has no price or phone | 7, 8 |
| 10 Phone view (later) | new page and components | own-work limits from another device | 9, HTTPS |
| 11 Waiting screen (later) | display tokens, new page | revoked token gets nothing; feed has no private fields | 9 |

**Order:** 1, then **2, 3, 4, 8 side by side**, then 5, then **6 and 7 side by side**, then 9.
WP1 also leaves stub route files so registration is never edited again. WP3 and WP7 both change `order-totals.ts` and `orders.ts`; they run one after the other. WP7 uses the publish call from WP8. WP6 calls only the API in 6.2, so it needs no change in WP7's files.

Every package must pass `npm test`. After WP1 the old appointment screen must still work until WP5 and WP6 replace it: WP1 keeps the old request shape as one line.

## 8. Not confirmed

- Exact walk-in, queue and status behaviour of DINGG, Vagaro, Booksy, GlossGenius and Zenoti's appointment book (pages refused, missing or unreadable).
- Mangomint processing time and resource pages showed only menus.
- Job title fields in other products (only a third-party mention for Fresha).
- What Indian salons need most. Visit a few before building walk-in extras.

[fr-add]: https://www.fresha.com/help-center/knowledge-base/team/101241-add-team-members-to-your-workspace
[fr-status]: https://www.fresha.com/help-center/knowledge-base/calendar/600-update-appointment-statuses
[fr-noshow]: https://www.fresha.com/help-center/knowledge-base/calendar/505-mark-appointments-as-no-shows
[fr-res]: https://www.fresha.com/help-center/knowledge-base/calendar/19-create-and-manage-resources
[fr-manage]: https://www.fresha.com/en-GB/help-center/academy/run-your-business/schedule-appointments/lessons/100253
[va-types]: https://support.vagaro.com/hc/en-us/articles/17310859833499-What-are-Employee-Types
[ze-queue]: http://help.zenoti.com/en/articles/2610332-queue-an-overview
[ze-idle]: https://help.zenoti.com/en/queue/onboard-and-set-up/general-settings-for-queue.html
[ze-walk]: https://help.zenoti.com/en/articles/6024427-how-to-add-a-guest-to-the-queue
[ph-remove]: https://support.phorest.com/hc/en-us/articles/360017831220-How-do-I-remove-a-staff-member-from-Phorest
[ph-dur]: https://support.phorest.com/hc/en-us/articles/360017457979-How-do-I-set-different-Service-durations-for-staff-members
[ph-plan]: https://support.phorest.com/hc/en-us/articles/19064238634642-How-can-I-quickly-find-the-next-available-appointment-for-a-client-Appointment-Planner
[ph-req]: https://support.phorest.com/hc/en-us/articles/4408009058834-How-do-I-mark-a-staff-member-as-being-Requested-in-an-appointment
[bo-icons]: https://support.boulevard.io/en/articles/5941417-appointment-status-icons
[bo-cancel]: https://support.boulevard.io/en/articles/5941385-canceling-appointments
[bo-time]: https://support.boulevard.io/en/articles/5941395-service-timing-options
[bo-report]: https://support.boulevard.io/en/articles/15591055-appointments-report
[bo-sched]: https://www.joinblvd.com/features/scheduling
[mm-add]: https://www.mangomint.com/learn/adding-a-staff-member/
[mm-wait]: https://www.mangomint.com/features/virtual-waiting-room/
[sq-staff]: https://squareup.com/help/us/en/article/6151-manage-square-appointments
[sq-price]: https://squareup.com/us/en/appointments/pricing
[gg-perm]: https://glossgenius.com/blog/multi-user-salon-booking-software-your-team-will-love
[gg-double]: https://glossgenius.elevio.help/en/articles/108-how-to-schedule-double-booked-or-overlapping-appointments
[bk-add]: https://support.booksy.com/hc/en-us/articles/16536054878354-How-do-I-add-a-staff-member
[bk-perm]: https://support.booksy.com/hc/en-us/articles/16535688940946-How-do-I-manage-staff-permissions
[di-nail]: https://dingg.app/business/nail-salon-software
[mi-staff]: https://support.miosalon.com/support/solutions/articles/19000067839-how-to-add-staff-along-with-login-access-and-restrictions-
