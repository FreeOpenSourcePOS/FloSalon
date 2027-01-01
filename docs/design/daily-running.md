# Reminders, repeat bookings and waitlist: design

Written 2027-01-01. Covers roadmap step 3. Builds on [scheduler.md](scheduler.md) and [repeat-visits.md](repeat-visits.md). Types: `shared/daily-types.ts`. Tables: `main/services/schema-v11.ts`.

Fixed limits: no server and no send cost, so **FloSalon never sends a message itself**. It opens WhatsApp with the text filled in (`frontend/src/lib/whatsapp-share.ts`) and records that it was opened. The screens say "Opened in WhatsApp", never "Sent" or "Delivered".

## 1. Reminders and follow-ups

A page **Reminders** (`/reminders`, menu item after Service board, needs `appointments.manage`) with two tabs.

### 1.1 Reminders

| Item | Rule |
|---|---|
| List | Visits `booked` or `confirmed` on one business day, by start time. Opens on the next business day; Today, Tomorrow and any date can be chosen |
| State | `to_remind`, `reminded` (opened for **this** start time), `confirmed` (visit status), `no_phone` |
| Moved visit | A record counts only while `for_start` equals the visit's `starts_at`, so a moved visit is to be reminded again |
| Actions | Message (records, then the state is `reminded`), Mark as done without a message (phoned them: `how = 'other'`), Undo, Confirm (the existing status change), Open in calendar |
| Past start | A visit whose start has passed is listed but is never counted as to remind |
| Also | "Remind" in the visit panel of the calendar records in the same way |

The record is written when the WhatsApp window has opened. If it fails to open, nothing is recorded.

### 1.2 Follow-ups

Clients with a card and a phone number, not erased, without an open visit today or later. One row per client; the first reason that fits.

| Reason | Who |
|---|---|
| `missed` | Last visit is a `no_show`, or `cancelled` with `client_cancelled`, `late_cancel` or `client_left`, in the last 14 days |
| `not_back` | Last `done` visit, or paid ticket, is at least `follow_up_days` ago (setting, 7 to 365, default 60) and at most a year before that |

"Last visit" is the newest by date, so someone who came after a no-show is not `missed`. A client on the waitlist is not listed.

Marked as followed up, a client leaves the list for 30 days (`hidden` with a count, and shown on request). **Do not message**: `customers.no_follow_up`, a switch on the client card and in the row's menu. Such clients are never in the follow-up list. Appointment reminders are not affected, since they are about a booking the client made. Follow-ups can count as marketing in some countries; the settings screen says so.

### 1.3 Texts

Settings, tab **Messages** (`settings.manage`): reminder, follow-up and waitlist texts, each at most 500 characters. Empty means the translated standard text in the salon's language. Placeholders `{client}`, `{date}`, `{time}`, `{services}`, `{salon}` are replaced literally once; anything else in braces stays as typed. Client text is never read as a pattern.

## 2. Repeat bookings

| Item | Rule |
|---|---|
| Pattern | Every 1 to 26 weeks, 2 to 26 visits in all, the last at most 2 years ahead. Same weekday and wall time, whatever the clocks do |
| Where | "Repeat" in the booking form, and "Repeat" on a saved visit that is not cancelled or a no-show. Dates that have passed are left out, and added visits count towards the 26 |
| Not with | Group bookings. Joining a group from a series visit is allowed and concerns that visit alone |
| Each visit | A normal visit of its own, linked by `appointments.series_id`. Everything else (board, tickets, reports, reminders) needs no change |
| People | "Any" is picked anew for each date. A named person stays |
| Prices | As on the day of booking, like every booking |

### 2.1 Check, then save all or nothing

`POST /appointments/series/check` answers every date with its clashes and what may be done: `free`, `warn` (may be booked anyway) or `blocked` (override or never clashes, or nobody free). The screen lists the dates. `blocked` dates can only be left out; `warn` dates are booked anyway or left out. Overrides are not offered for a whole series.

Saving sends the choices as `skip` and `book_anyway`, lists of dates. If a date has a clash that is not covered by them, nothing is saved and the answer is 409 `series_clash` with the same list of dates. The first visit cannot be skipped; its own clashes use `book_anyway` and `override` as today.

### 2.2 Changing this and later visits

| Action | Rule |
|---|---|
| Edit | Asks "Only this one" or "This and later ones" when later open visits exist. Later: same shift in days, the new wall time, and the new services, people and timings. Lines keep their id where the service at that place is the same. Notes change only if they changed here; the client cannot change for later ones |
| Drag in the grid | Always only this one |
| Cancel | Same question. Reason and note go on each |
| What is later | Visits of the series that start after this one and are `booked` or `confirmed`, with no line started and no ticket. Others stay as they are |
| Skipped | A later visit left out of a change stays as it was |

Each visit gets its own history row, with the series in its data.

### 2.3 Showing it

A repeat icon on the calendar block, list and panel, with "3 of 8". The number counts the visits of the series that are not cancelled, by start. A stylist's own view does not carry it.

## 3. Waitlist

For a client who wants a time that is taken. Opened with a **Waitlist** button with a count in the calendar toolbar, in the side panel.

| Item | Rule |
|---|---|
| Entry | Client (card, or name and phone), 1 to 10 services in order, a person or any, dates from and to (to at most 180 days ahead), optional time from and to, note |
| Status | `waiting`, `booked`, `closed`. `waiting` with its last date past is shown under "Date passed", and can be extended |
| Order | Oldest first. There is no automatic priority and nothing is booked by itself |
| Find a time | First 6 starts in the wanted dates and times at which nothing clashes and somebody is free, on 15 minute steps, today from now. At most 3 a day, an hour or more apart. Looks at most 31 days ahead of the later of today and the first date |
| Book | A start, or "Choose a time", opens the booking form filled in. Saving with `waitlist_id` sets the entry to `booked` in the same transaction |
| Offer | Opens WhatsApp with the waitlist text for a chosen start. Recorded, and shown on the entry. It holds no time |
| A time comes free | After a cancel, no-show or move to another time, `GET /waitlist/matches` with that time answers who fits. The calendar shows "2 people are waiting for this time" with "Show" |
| From the form | When the booking form finds a clash or nobody free: "Add to waitlist", filled in from the form |

Fits: the day is in the dates, the freed start is within the times, the person is the wanted one or any and does all the services, and the freed length holds the client time of the services.

Needs `appointments.manage`. Stylists do not see it.

## 4. Data and API

Schema 11, additions only: `appointments.series_id`, `appointment_series`, `waitlist`, `client_messages`, `customers.no_follow_up`.

| Route | Answer | Permission |
|---|---|---|
| GET `/reminders?date=` | `RemindersAnswer` | `appointments.manage` |
| GET `/reminders/follow-ups` | `FollowUpsAnswer` | `appointments.manage` |
| POST `/reminders/messages` | `{ message: ClientMessage }`, 201 | `appointments.manage` |
| DELETE `/reminders/messages/:id` | `{ message }`; only on the day it was made | `appointments.manage` |
| GET, PUT `/reminders/settings` | `{ settings: MessageSettings }` | GET `appointments.manage`, PUT `settings.manage` |
| PUT `/reminders/clients/:id/no-follow-up` `{ value }` | `{ no_follow_up }` | `appointments.manage` |
| POST `/appointments/series/check` | `SeriesCheckAnswer` | `appointments.manage` |
| POST `/appointments` with `repeat` | as today, plus `series: SeriesResult` | `appointments.manage` |
| POST `/appointments/:id/repeat`, body `RepeatRequest` itself | `{ appointment, series: SeriesResult }`, 201 | `appointments.manage` |
| PUT `/appointments/:id` with `following` | as today, plus `series: SeriesResult` | `appointments.manage` |
| POST `/appointments/:id/series/cancel` `{ version, reason, note }` | `{ appointment, series: SeriesResult }` | `appointments.manage` |
| GET `/waitlist` | `{ entries: WaitlistEntry[], today }` | `appointments.manage` |
| POST `/waitlist`, PUT `/waitlist/:id` | `{ entry }` | `appointments.manage` |
| POST `/waitlist/:id/close`, `/reopen` `{ version }`. A booked entry reopens only when its appointment was cancelled or missed | `{ entry }` | `appointments.manage` |
| GET `/waitlist/:id/openings` | `{ openings: Opening[] }` | `appointments.manage` |
| GET `/waitlist/matches?starts_at=&minutes=&staff_id=` | `{ entries }` | `appointments.manage` |

**Merging** clients moves all four places. **Erasing** deletes their waitlist entries and messages (also those without a card under their phone) and needs nothing for series, which hold no personal data.

Live updates: `visits` for all of this, so every open screen refreshes.

## 5. Left out

Automatic sending, SMS and e-mail; monthly patterns ("first Tuesday"); repeat for groups; holding an offered time; birthdays and campaigns; online waitlist.
