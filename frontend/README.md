# PayLink demo console (`/demo`)

A zero-dependency, static client for the real NestJS API. It works both at
<http://localhost:3000/demo> and when `index.html` is opened directly as a file,
so the scripts are plain classic scripts (no ES modules, no build step).

## Section map

| File | Responsibility |
| --- | --- |
| `index.html` | Page shell: auth bar, four role tabs, role panels, live API inspector, asset links and script order. |
| `css/layout.css` | Theme variables, header, tabs, workspace/inspector columns and responsive rules. |
| `css/components.css` | Cards, grids, forms, buttons, badges, KPIs, tables and the JSON output pane. |
| `js/core.js` | Shared runtime: API client, auth/JWT badge, health check, tab switching, wallet rendering, biller catalog loader and idempotency-key generator. |
| `js/customer.js` | Customer panel: wallet top-up/history, billers, inquiry, pay, status and refund request. |
| `js/agent.js` | Agent panel: float wallet, cash top-up for a customer and commission payment. |
| `js/support.js` | Support panel: payment search, refund approve/reject, account block/unblock and audit log. |
| `js/admin.js` | Admin panel: daily totals, catalog CRUD, fee rules, config and user verification. |
| `js/boot.js` | Startup: base URL, report date, default keys, auth badge and first health check. Loaded last. |

Every section uses the same `api()` / `run()` helpers from `core.js`, so the
right-hand inspector shows the exact method, path, status and response body.

## Run

Start the stack from the repo root (see the root `README.md`), then open
<http://localhost:3000/demo>. Register a customer in the top bar, top up the
wallet, load billers, run an inquiry with `METER-001` and pay with a stable
`Idempotency-Key`. Repeating the same pay call replays the original payment.

Roles other than `CUSTOMER` can be tested by promoting a registered phone in
the database (the page has the SQL snippet under "Demo Role Setup"), then
logging in again.

## Verify

`src/paylink-cli.spec.ts` checks that the shell links every asset, loads the
scripts in order, contains all four role panels and that the sectioned files
still call the real endpoints:

```bash
npm test -- --watch=false --runInBand
```

`node --check js/*.js` also verifies each section parses on its own.
