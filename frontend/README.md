# PayLink Demo Console (`/demo`)

A zero-dependency, static operations console for the NestJS API. It works both at <http://localhost:3000/demo> and when `index.html` is opened directly as a file, using classic scripts (no bundler or build step).

## File Map

| File | Responsibility |
| --- | --- |
| `index.html` | App shell: left sidebar, top bar (`Dark` toggle, `View As` role switcher, `Demo Sign-In`), 4 role panels, Sign In/Register modal, and collapsible bottom API Log drawer. |
| `css/layout.css` | Dark/light theme variables, sidebar, topbar, responsive grid, and sub-view switching. |
| `css/components.css` | KPI cards, clickable biller picker cards, bill summary/receipt boxes, tables, modal, toast, and API drawer. |
| `js/core.js` | Shared runtime: `api()` client, JWT session badge, `Demo Sign-In`, sidebar navigation, wallet & biller card rendering, and idempotency-key generator. |
| `js/customer.js` | Customer views: Wallet & History, guided 2-step Pay a Bill, and Status & Refunds. |
| `js/agent.js` | Agent views: Agent Float & Commissions, Customer Cash Top-Up, and Pay for Customer. |
| `js/support.js` | Support views: Search Payment, Refund Approvals, Account Blocks, and Audit Logs. |
| `js/admin.js` | Admin views: Daily Totals KPIs & failure breakdown, Billers & Services CRUD, Fee Rules & Daily Limits, and Verify Users. |
| `js/boot.js` | Startup: base URL, default dates/keys, auth badge, initial role view, health check, and catalog load. Loaded last. |

## Run

1. Start the stack and seed demo data from the repo root:
   ```bash
   docker compose up --build -d
   npm run seed:demo
   ```
2. Open <http://localhost:3000/demo>.
3. Pick a role in **View As** (`customer`, `agent`, `support`, `admin`) and click **Demo Sign-In**, or click **Sign In / Register** in the sidebar to create a custom customer account.

## Verify

`src/paylink-cli.spec.ts` checks that `index.html` links all assets in order, contains all four role panels, and calls the real API endpoints:

```bash
npx jest src/paylink-cli.spec.ts --watch=false --runInBand
```
