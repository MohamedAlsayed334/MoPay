# Design pack

The PlantUML sources (`.puml`) are the source of truth. The PNG files are generated previews for the PDF report, not hand-drawn screenshots.

| # | Diagram | Source | Preview | Status |
| --- | --- | --- | --- | --- |
| 01 | Use case | [01-use-case.puml](01-use-case.puml) | [01-use-case.png](01-use-case.png) | Reviewed 2026-11-25 |
| 02 | Domain class | [02-class-domain.puml](02-class-domain.puml) | [02-class-domain.png](02-class-domain.png) | Reviewed 2026-11-25 |
| 03 | Sequence: pay a bill | [03-sequence-pay-bill.puml](03-sequence-pay-bill.puml) | [03-sequence-pay-bill.png](03-sequence-pay-bill.png) | Reviewed 2026-11-24 |
| 04 | Sequence: refund a failed payment | [04-sequence-refund-failed.puml](04-sequence-refund-failed.puml) | [04-sequence-refund-failed.png](04-sequence-refund-failed.png) | Reviewed 2026-11-24 |
| 05 | Payment state | [05-state-payment.puml](05-state-payment.puml) | [05-state-payment.png](05-state-payment.png) | Reviewed 2026-11-24 |
| 06 | ER | [06-er-database.puml](06-er-database.puml) | [06-er-database.png](06-er-database.png) | Reviewed 2026-11-24 |
| 07 | Architecture (extra) | [07-architecture.puml](07-architecture.puml) | [07-architecture.png](07-architecture.png) | Reviewed 2026-11-24 |

The six diagrams required by the brief keep numbers 01–06. Diagram 07 is the extra hexagonal modular-monolith view used to explain module boundaries and the Phase 2 event-driven evolution.

## Regenerate previews

From the repository root, with PlantUML and Graphviz installed:

```sh
java -jar plantuml.jar -tpng docs/design/*.puml
```

PlantUML writes each PNG next to its source file. Re-run this command after any `.puml` edit.

## Review notes

- **01** — six actors: Customer, Agent (a specialised Customer), Admin, Support, the biller systems and the scheduler timer. `Apply biller result` is the single entry point shared by the TopUpNet callback, `Re-query Unknown payments` and nightly reconciliation, matching the architecture note for 07. Agent-initiated payment includes both `Pay a bill` and `Agent commission` (D-8); the legend states that the requester's own wallet is charged, that replays are idempotent and that every money movement writes an audit row. Notifications are reached from both `Pay a bill` and `Apply biller result`, so the Completed / Failed / Unknown / Refunded cases in US-22, US-23 and US-32 are covered. The legend documents that `Release hold and refund failed payment` has no human actor and is triggered when the payment becomes Failed. Layout only: Customer, Agent, the biller systems and the scheduler sit on the left and Admin/Support on the right beside their own use cases, so actor lines no longer cross the diagram.
- **02** — all 17 canonical entities from `docs/requirements.md` §3, the eight modules from Q13, the exact eight `PaymentState` values, and 16 enums including `Bucket` (AVAILABLE/HELD), `AttemptType` and `BlockType` (AUTO/MANUAL, D-5). Classes are coloured by module instead of being drawn in package boxes, and the 16 enums are listed in the legend rather than drawn as separate boxes, so the associations are no longer forced across the picture. `Wallet` has no balance column: `/availableBalance` and `/heldBalance` are derived from `LedgerEntry` rows, with the double-entry and decimal rules in the legend. The `owns` association reads 0..1 user per wallet and exactly one wallet per user, which leaves system wallets unowned. **Open:** `Payment` shows `initiatedByUserId`, `payerWalletId`, `billerServiceId` and `inquiryId` only as associations, not as attributes; the ER has them as columns, so the two diagrams are not identical on that detail.
- **06** — all 17 tables and no `OutboxEvent` (Q14). `payments` carries `initiated_by_user_id`, `payer_wallet_id`, `idempotency_key` and `request_hash` with the requester-scoped `UNIQUE` note (D-14); `inquiries.expires_at` is present (D-6); `wallets` has no balance column and documents the `SELECT ... FOR UPDATE` lock; `ledger_entries.amount` is signed `numeric(18,2)` with insert-only rows that sum to zero per `transaction_id`. Column widths cover the longest state and reason values, and `settlement_files` has `UNIQUE (biller_id, business_date)`.
- **03** — checked against brief section 2.2 and US-8/9/10/12/13/15/16/17/22/23/31/32: the inquiry snapshot stores amount, fee, total and the 10-minute expiry (D-6); the idempotency key is requester-scoped with the `UNIQUE` constraint settling races (D-14); the fraud chain, wallet row lock before the hold, the 10 s timeout and the 1/5/15 minute re-query note follow D-1, D-4, D-5 and D-11. Agent commission is credited only on success (D-8) and the settle entries match the journal example in `docs/team-notes.md` §4. **Open:** the `Completed` state change and the settle ledger entries are drawn as separate steps, not explicitly one DB transaction; no `PaymentAttempt` row is shown for the biller call; the stored inquiry expiry is not checked at payment time.
- **04** — checked against US-13/14/15/22/23/26/32 and D-10/D-12: both triggers are shown (AquaCo error code mapped by the adapter, and re-query / callback / reconciliation through `ApplyBillerResult`); the `Payment` row is locked, an already-final state is ignored and logged as a duplicate, and Failed → release hold → Refunded with `AuditLog` happens in one DB transaction. Notification failure retries three times and leaves the money unchanged (hard case 5). **Open:** the D-12 branch where no settlement file arrives (stay `Unknown`, raise a support alert, no refund) is not drawn; push is named in the final message but only the SMS send is modelled.
- **05** — checked against brief section 2.5: exactly nine transitions, one start marker and the three final states (`Completed`, `Rejected`, `Refunded`). `Unknown` is never refunded automatically; the timeout label points to the 10 s live-biller rule and to D-11 for TopUpNet.
- **07** — hexagonal modular monolith with the eight modules from the brief. Payment Processing owns the `BillerGateway` port and never imports Biller Integration; the adapters implement the port. The TopUpNet callback, retries and reconciliation all use the single `ApplyBillerResult` entry point, so duplicates and `Unknown` resolution are handled in one place. Notifications use in-app events (Observer) now and can move to a broker in Phase 2.
