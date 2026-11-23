# Design pack

The PlantUML sources (`.puml`) are the source of truth. The PNG files are generated previews for the PDF report, not hand-drawn screenshots.

| # | Diagram | Source | Preview | Status |
| --- | --- | --- | --- | --- |
| 01 | Use case | — | — | Not added yet |
| 02 | Domain class | — | — | Not added yet |
| 03 | Sequence: pay a bill | — | — | Not added yet |
| 04 | Sequence: refund a failed payment | — | — | Not added yet |
| 05 | Payment state | [05-state-payment.puml](05-state-payment.puml) | [05-state-payment.png](05-state-payment.png) | Reviewed 2026-11-24 |
| 06 | ER | — | — | Not added yet |
| 07 | Architecture (extra) | [07-architecture.puml](07-architecture.puml) | [07-architecture.png](07-architecture.png) | Reviewed 2026-11-24 |

The six diagrams required by the brief keep numbers 01–06. Diagram 07 is the extra hexagonal modular-monolith view used to explain module boundaries and the Phase 2 event-driven evolution.

## Regenerate previews

From the repository root, with PlantUML and Graphviz installed:

```sh
java -jar plantuml.jar -tpng docs/design/*.puml
```

PlantUML writes each PNG next to its source file. Re-run this command after any `.puml` edit.

## Review notes

- **05** — checked against brief section 2.5: exactly nine transitions, one start marker and the three final states (`Completed`, `Rejected`, `Refunded`). `Unknown` is never refunded automatically; the timeout label points to the 10 s live-biller rule and to D-11 for TopUpNet.
- **07** — hexagonal modular monolith with the eight modules from the brief. Payment Processing owns the `BillerGateway` port and never imports Biller Integration; the adapters implement the port. The TopUpNet callback, retries and reconciliation all use the single `ApplyBillerResult` entry point, so duplicates and `Unknown` resolution are handled in one place. Notifications use in-app events (Observer) now and can move to a broker in Phase 2.
