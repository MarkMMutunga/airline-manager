# Skyline Ops

Skyline Ops is a browser-based airline operations dashboard for managing flights, aircraft, crew, routes, and bookings from a single workspace. It is built as a static web application with plain HTML, CSS, and JavaScript, with optional Supabase authentication and cloud synchronization.

## Overview

The application provides an operational view of a small airline demo environment. On first launch it seeds local demo data into the browser so the dashboard, tables, and map are immediately usable. Users can review flight status, monitor route and aircraft utilization, assign crew, create bookings, inspect airport weather, and export operational reports.

## Features

- **Operations dashboard**: KPIs for flights, aircraft, crew, bookings, revenue, and on-time performance.
- **Interactive world map**: Airports, routes, and in-progress flight visualization based on departure and arrival times.
- **Live airspace context**: Nearby OpenSky aircraft count and sampled markers, with bounded-area requests, shared four-minute polling, stale-data indication, and graceful fallback when the public endpoint is unavailable. These public-airspace aircraft are separate from the app's scheduled route simulation.
- **Airport weather**: Current weather from Open-Meteo and operational weather alerts.
- **Flight management**: Editable schedules and statuses, automatic departure/arrival transitions based on the schedule, arrival estimates, progress, active-aircraft availability checks, and overlapping schedule validation.
- **Crew management**: Editable crew profiles, flight assignment/reassignment with overlap conflict protection, and duty-hour review indicators.
- **Aircraft management**: Configure commercial or private aircraft, allocate seats by cabin, set per-seat fares, and track private whole-aircraft charter prices. Update fleet status, complete maintenance directly from the aircraft table, and track service intervals separately from lifetime flight hours.
- **Route analytics**: Editable routes that preserve linked flights, plus status-aware flight counts, bookings, revenue, load factor, and fare-configuration-based revenue forecasts.
- **Booking controls**: Editable group bookings with multiple seats and calculated, read-only total fares; an interactive cabin seat map with per-flight seat availability; per-flight and per-cabin inventory limits; private seat sales or exclusive whole-aircraft charters; and cabin revenue/load summaries.
- **Authentication (optional)**: Supabase email sign-in, account creation, session restoration, and sign-out.
- **Cloud sync (optional)**: User-scoped Supabase persistence after schema installation, with localStorage fallback.
- **Exports**: Complete JSON backup, Flights CSV, and Bookings CSV.
- **UI**: Light/dark themes with saved preference, responsive layout, and branded SVG favicon.

### Aircraft fares and private charter

Commercial aircraft store seat counts and fixed per-seat fares for Economy, Business, and First. Total aircraft capacity is calculated from those cabin allocations, and new bookings use the selected aircraft's configured fare. Group bookings can reserve multiple seats under one passenger or group name; the total is the per-seat fare multiplied by the number of selected seats. When editing without changing the flight, booking type, or cabin, the saved per-seat fare is retained and the total adjusts to the selected seat count.

Private aircraft use a single Private cabin with a per-seat fare and can also be booked as an exclusive whole-aircraft charter at the configured charter price. A charter cannot share a flight with seat bookings, and seat sales are unavailable once a charter is booked. This is a practical demo model: commercial fares are commonly route-, date-, and demand-sensitive ([IATA retailing](https://www.iata.org/en/programs/airline-distribution/retailing/)), while actual private charter pricing is typically itinerary- and operation-specific ([Air Charter Service](https://www.aircharterservice.com/about-us/news-features/blog/how-much-does-it-cost-to-charter-a-private-jet)).

Existing aircraft without cabin data are migrated locally using a default 75/20/5 commercial seat split and demo fares; a private aircraft gets one Private cabin and default seat/charter prices. Existing booking prices remain stored as historical snapshots.

Seat bookings use interactive 2D and stylized 3D cabin views sized to the selected aircraft's configured cabin inventory. In 3D view, drag to orbit and scroll to zoom; occupied seats remain unavailable and selecting seats fills the booking form. Seat IDs for a group booking are stored as a comma-separated list in the existing booking `seat` field, so no database migration is needed. The 3D cabin is procedural rather than aircraft-specific because the demo does not store detailed seat coordinates or model assets.

## Technology Stack

- **Frontend**: HTML, CSS, vanilla JavaScript (no bundler/build step)
- **Mapping**: Leaflet + OpenStreetMap tiles
- **Weather**: Open-Meteo
- **Live aircraft data**: OpenSky Network public endpoint
- **Authentication/data sync**: Supabase (`@supabase/supabase-js` browser client pattern/config)
- **Testing**: Node.js built-in test runner (`node --test`)
- **Deployment**: GitHub Actions workflow for GitHub Pages

## Project Structure

```text
.
├── index.html                 Application markup and view templates
├── favicon.svg                Browser tab/bookmark icon
├── css/
│   └── styles.css             Layout, responsive styling, light/dark themes
├── js/
│   ├── app.js                 State, rendering, interactions, APIs, auth, exports, sync
│   ├── operations.js          Shared safe-rendering and operational state helpers
│   └── supabase-config.js     Supabase project URL and browser-safe publishable key
├── tests/
│   └── operations.test.js     Scheduling and load-factor rule tests
├── supabase-schema.sql        Supabase tables and Row Level Security policies
├── package.json               Test script metadata
└── .github/workflows/
    └── deploy.yml             GitHub Pages deployment workflow
```

## Getting Started

### Prerequisites

- A modern web browser.
- Optional: Python 3 (or any static file server) for local serving.
- Optional: Node.js 18+ to run tests.
- Optional: A Supabase project for authentication/cloud sync.

### Run Locally

This is a static browser application. No package installation is required for normal use.

1. Clone the repository.
2. Open `index.html` directly in a browser, or serve the repository root with a static server.
3. Use the navigation controls to switch between Dashboard, Flights, Aircraft, Crew, Routes, and Bookings.
4. Demo data is seeded automatically on first launch.

Example local server with Python:

```bash
python -m http.server 8000
```

Then open `http://localhost:8000`.

## Data Storage and Persistence

- **Local storage**: Operational data is stored in `localStorage` under the key `airline-ops-data-v2` (flights, aircraft, crew, routes, bookings, activity history).
- **Theme preference**: Stored separately so it persists between visits.
- **Reset behavior**: Clearing browser site data resets local application state and demo data.

### Supabase Cloud Sync

Cloud persistence is optional and requires the database schema to be installed:

1. Open the Supabase project SQL Editor.
2. Run the contents of `supabase-schema.sql`.
3. Keep Row Level Security enabled on every table. Re-run the schema after upgrading; it adds flight timestamps, aircraft service/cabin configuration, and booking-type columns needed by the updated app.
4. Sign in to Skyline Ops with a configured Supabase user.

Behavior after setup:

- If a signed-in user has no cloud records, the app can migrate current local data to Supabase.
- If cloud records exist, they are loaded into the dashboard.
- Subsequent local changes, including deletions, are synchronized for that signed-in user. Activity history is replaced as a bounded list to avoid duplicate rows.
- Browser-cached cloud data is associated with its account and is not migrated to a different signed-in account.
- A cloud sync failure is reported in the header; local data remains available.
- The app falls back to local storage when the schema or network is unavailable.

## Authentication

The app reads Supabase configuration from `js/supabase-config.js`.

- The **publishable (anon) key** is intended for browser use.
- **Never** place a service-role key, secret API key, or privileged credential in client-side files.
- Email confirmation and related auth behavior are controlled in the Supabase dashboard under Authentication settings.

## External Services

| Service | Purpose | Notes |
|---|---|---|
| Leaflet | Interactive map rendering | Loaded by the app |
| OpenStreetMap | Map tiles/attribution | Requires internet access |
| Open-Meteo | Airport weather | Requires internet access |
| OpenSky Network | Nearby airspace aircraft count/markers | Public endpoint may be rate-limited/unavailable; requests are bounded around network airports and the app falls back gracefully |
| Google Fonts | Space Grotesk / DM Mono | Requires internet access |
| Supabase | Auth and optional cloud sync | Requires valid project config and schema |

Core local tables and locally stored data continue to function if external services are unavailable, though map/weather/live-airspace features may degrade.

## Exports

Use the download/export control in the header to generate:

- **JSON backup** of the current application state
- **Flights CSV** report
- **Bookings CSV** report

## Testing

The repository includes dependency-free Node.js tests for scheduling, aircraft configuration and fares, private charter exclusivity, route analytics, crew assignment rules, aircraft service intervals, booking capacity, multi-seat group bookings, and seat assignments.

Run tests:

```bash
npm test
```

## Deployment

A GitHub Actions workflow is provided at `.github/workflows/deploy.yml`.

- Trigger: push to `main` (and manual dispatch).
- Target: GitHub Pages.
- Setup: after the first workflow run, enable GitHub Pages in repository settings with **GitHub Actions** as the source.

## Development Notes

- Keep state changes centralized in `js/app.js` and preserve the existing template-based view structure.
- This project has no bundler; edit source files directly.
- Schedule checks use route distance and an estimated cruise speed of **850 km/h** to calculate flight windows. This supports local validation and visualization and is **not** a substitute for certified dispatch or aviation scheduling software.
- Flights transition from Scheduled/Boarding to Departed at scheduled departure, then to Arrived at scheduled arrival. Delayed flights require an explicit status update; manual status updates record the time of the user action.
- Aircraft service is due every 20,000 flight hours since the last recorded service. Completing maintenance records the current lifetime hours as the new service baseline without resetting the aircraft's total hours.
- When changing behavior, run `npm test` and verify affected UI flows manually in a browser.

## Security Notes

- Treat `js/supabase-config.js` as public client configuration only.
- Rely on Supabase Row Level Security for data protection; do not weaken RLS policies.
- Do not commit secrets, service-role keys, or private tokens.

## License

This project is **not fully open source**. It is distributed under the Skyline Ops Proprietary Software License. Use, copying, redistribution, commercial use, hosting, and derivative distribution are restricted unless Mark Mikile Mutunga grants prior written permission. See [LICENSE](./LICENSE) for the full terms and contact details.