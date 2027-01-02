# Store listing

Text to paste into App Store Connect and Partner Center. It claims only what the [README](../README.md) lists.
Packaging is described in [releasing.md](releasing.md).

## Supplied by the owner

Neither store takes a listing without these, and none are in this repository:

- **Privacy policy URL.** It has to cover FloConnect phone reports and support tickets, which send data off the computer when used.
- **Support URL.**
- **Screenshots** taken from the store build, with made-up customers and staff.

The stores also ask for an age rating and a data privacy declaration. Answer these yourself.

## Both stores

**Name**

```text
FloSalon
```

**Category:** Business

**Short description** (also the App Store's promotional text)

```text
Salon calendar and till in one: bookings, bills, staff pay, packages, stock and reports, kept on your own computer. No account needed.
```

## Mac App Store

**Subtitle** (30 characters at most)

```text
Salon POS that works offline
```

**Keywords** (100 characters at most)

```text
spa,barber,appointments,billing,receipt,stylist,beauty,invoice,tax,checkout,hairdresser,till
```

**Full description**

```text
FloSalon runs a salon from one computer: calendar, till, staff, clients, stock and reports. The records stay on that computer, and no account is needed.

CALENDAR
Day, week, rooms and list views. Book several services at once, take walk-ins, set processing and clean-up time, and avoid double bookings of people, rooms and machines. Repeat bookings and a waitlist are built in. There is no online booking.

TICKETS AND BILLS
Services and retail products with a person for each, discounts, part payments, tips, and refunds with a credit note. Close the day with counted cash.

PACKAGES, MEMBERSHIPS AND GIFT VOUCHERS
Sell them at the till and use them on a ticket.

STAFF
Roles for owner, manager, front desk, service staff, assistant and accountant. Working hours, leave, commission and tips. People can be booked without ever signing in. Stylists can open their own day on a phone over the salon's Wi-Fi.

CLIENTS
Visits, notes, color formulas, patch tests and loyalty points. Reminders and follow-ups open WhatsApp with the text filled in; you press send.

STOCK AND REPORTS
Retail stock with purchases and shelf counts. Reports for any dates, with CSV downloads.

YOUR REGION
Many countries, currencies and time zones, and 32 languages, including right-to-left ones.

TAXES
Country tax packs that work offline, or your own rates. Rates are a starting point: check them with your accountant.

RECEIPTS
Print to ESC/POS receipt printers on your network or set up in macOS, in the store's language.

SHARE AND REPORT
Share a bill through a WhatsApp link with the text filled in. FloSalon sends nothing itself. If you turn it on, see live, encrypted reports on your phone in the RevFlo app. Send support tickets from Settings.

APPEARANCE
Light, dark or system theme, with preset or custom colors.
```

**Review notes**

```text
FloSalon needs no account, sign-up or demo login, and it works without an internet connection. All data is stored on this Mac.

First start:
1. The "Set up your salon" screen appears. Choose a language, country, currency and time zone.
2. Enter any salon name, your name, an email address (for example owner@example.com) and a password of 4 or more characters. The phone number can stay empty. This creates a local owner profile on this Mac, not an online account.

To try it:
1. Services: add a service with a price.
2. POS: add the service to a ticket, choose yourself as the person who does it, check out and take a cash payment.
3. Staff: add a person who does services, then open Appointments to book a time.
4. Stock and Reports in the sidebar show what was sold.

A printer is not required. FloSalon can print to ESC/POS printers on the local network or to ones set up in Printers & Scanners.

Network use: the interface is served by a server inside the app, which also announces itself on the local network (incoming connections). Outgoing connections are used for network printers and for optional features: phone reports (off until turned on) and support tickets (only when the user sends one).
```

## Microsoft Store

**Search terms** (7 at most)

```text
salon POS
salon billing
salon appointments
barber shop POS
spa POS
receipt printing
offline POS
```

**Full description:** the one above, with this under RECEIPTS:

```text
Print to ESC/POS receipt printers on your network or through a Windows printer, in the store's language.
```

**Notes for certification:** the review notes above, with "this Mac" changed to "this computer" and the printer line changed to:

```text
A printer is not required. FloSalon can print to ESC/POS printers on the local network or through a Windows printer.
```

**Restricted capability** (asked for `runFullTrust`)

```text
FloSalon is a packaged Win32 desktop app (Electron). It needs runFullTrust to run, to keep its local database, to serve its own interface and to send receipts to printers.
```
