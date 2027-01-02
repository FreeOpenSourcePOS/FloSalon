# FloSalon

A self-hosted point of sale for salons: tickets, bills, staff, customers, taxes and receipts on one
computer, with no account needed. It is an Electron app with an Express API, a SQLite database and a
Next.js interface, and shares much of its code with FloCafe.

The original feature checklist is in [docs/planning.md](docs/planning.md).

## Download

Installers for Windows, macOS and Linux are on the [releases page](https://github.com/FreeOpenSourcePOS/FloSalon/releases).

## What it does

- **Tickets and bills:** services and retail products, a person per service, discounts, part payments, cash change, loyalty wallet.
- **Appointments:** a day view with a column per stylist, no double bookings, and checkout into a ticket at the booked prices. Stylists see their own appointments. Repeat bookings, a waitlist, and a list of who to remind or follow up. Messages are `wa.me` links; there is no online booking.
- **Staff:** owner, manager, cashier and stylist roles; sign-in by email or phone number. Permissions are in `shared/permissions.ts`.
- **My day:** a stylist's own appointments on their phone, over the salon's Wi-Fi.
- **Stock:** levels, history, purchases from suppliers and shelf counts for retail products.
- **Reports:** sales, payments, items, staff, bills, tax, appointments and prepaid for any dates, with CSV downloads.
- **Regions:** every country, currency and time zone FloCafe has, and 32 languages, including right-to-left ones.
- **Taxes:** country packs from [FloSalon-Plugins](https://github.com/FreeOpenSourcePOS/FloSalon-Plugins), bundled so they work offline, or manual rates. Rates are a starting point; check them with an accountant.
- **Printers:** ESC/POS over the network, a system print queue or WebUSB. Receipts use the store's language. English and other text the printer has letters for is sent as text; everything else is drawn with the computer's fonts and sent as an image. Some Linux systems need the Noto fonts installed for that (`fonts-noto`, `fonts-noto-cjk`).
- **WhatsApp:** a bill is shared by opening a `wa.me` link with the text filled in. FloSalon sends nothing itself.
- **Phone reports:** live, encrypted reports in the RevFlo app through FloConnect. Off until the owner turns it on.
- **Support tickets:** sent to FloPOS from Settings. The first ticket registers the salon there.
- **Appearance:** light, dark or system theme with preset or custom colors.

## Development

Needs Node 22.12 or later.

```bash
npm install
npm run dev       # builds the interface and the app, then starts it
npm test          # builds the app and runs the tests
npm run build:mac # also build:win and build:linux
```

The API listens on port 3001, or the next free port when another app such as FloCafe is using it.
Set `PORT` to choose another. For `npm run dev:frontend`, set `NEXT_PUBLIC_API_URL` to the API address,
such as `http://localhost:3001/api`, and open the interface at `http://localhost:3000`, the only other
origin the API accepts.

Only this computer can reach FloSalon until the owner turns on **Allow other devices on this network**
in Settings, under Business. It then also answers as `flosalon.local`. The connection is plain HTTP.

| Folder | Contents |
| --- | --- |
| `main/` | Electron app, API, database, printers, tax engine, FloConnect |
| `shared/` | Code used by both the app and the interface |
| `frontend/` | Next.js interface; texts are in `src/lib/i18n/messages` |
| `tests/` | Tests against the compiled API with a temporary database |

Releases and store listings are described in [docs/releasing.md](docs/releasing.md).

## License

MIT, see [LICENSE](LICENSE).
