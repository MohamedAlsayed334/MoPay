# PayLink (MoPay) — Requirements Pack, Phase 1

> Stack: NestJS (TypeScript), Node 24, PostgreSQL 17, Docker Compose, GitHub Actions.

## 1. Problem summary

PayLink is a bill-payment and wallet backend for Egypt. Customers (and agents at shops) pay electricity, water, mobile top-up and internet bills from a wallet. PayLink earns a service fee per payment and pays agents a commission.

Because PayLink holds customer money, the system must be correct when things go wrong: duplicate requests, slow or silent billers, concurrent payments on one wallet, and failed notifications. Money is moved through a ledger (never overwritten), reserved with a hold before the biller is called, and returned only when PayLink is sure the biller did not receive the payment. Billers use different protocols (REST/JSON, SOAP-style XML, async callback, daily CSV), so each is hidden behind an adapter, and new billers must be addable without touching other modules.

## 2. Stakeholders

| Stakeholder | Interest |
|---|---|
| Customer | Pay bills fast, never be charged twice, see clear status |
| Agent | Pay on behalf of customers, take cash top-ups, earn commission |
| Admin | Manage billers, fees, limits; view daily totals |
| Support employee | Investigate payments, block/unblock accounts, review reconciliation differences |
| Biller (ElectroCo, AquaCo, TopUpNet, NetCo) | Receive correct payments, be paid fast |
| PayLink management | Revenue, trust, scalability on the busiest day |
| Regulator / auditor | Complete audit trail of money movements |

## 3. Naming conventions (use these exact names in every diagram and in code)

### Entities (use these names in every diagram and in code)

`User(role)`, `Wallet`, `LedgerEntry`, `Payment`, `PaymentAttempt`, `PaymentEvent`, `Biller`, `BillerService`, `FeeRule`, `ConfigSetting`, `Refund`, `AuditLog`, `Notification`, `AccountBlock`, `SettlementFile`, `ReconciliationItem`, `Inquiry`. These 17 entities are the tables shown in the ER.

- `User.role` is `CUSTOMER`, `AGENT`, `SUPPORT` or `ADMIN`. "Customer" and "Agent" in the stories are roles of `User`, not separate tables (D-18).
- `PaymentAttempt` is one row per call to a biller: the initial send, each re-query and each callback.
- `Payment` has `initiated_by_user_id` (the requester) and `payer_wallet_id` (the wallet actually charged). `Payment.idempotencyKey` is **unique per requester** via `UNIQUE(initiated_by_user_id, idempotency_key)` on `Payment`, not an entity (see D-14).
- `availableBalance` and `heldBalance` are **derived from `LedgerEntry` rows**. There is no balance column to overwrite.

Supporting concepts (`Hold`, `Commission`) appear in the ER where needed and as simple classes in code. `Hold` is a reservation recorded as `LedgerEntry` rows; `Commission` is 40% of the fee credited as a `LedgerEntry`.
- `PaymentEvent` is a table with one row per allowed lifecycle transition, including timestamp and reason (US-11, US-20).
- `ConfigSetting` stores editable fee and limit values with an audit trail (US-24, NFR-8).

Payment states (exact): `Initiated, FundsHeld, SentToBiller, Completed, Failed, Unknown, Rejected, Refunded`.

## 4. User stories

Priorities: Must / Should / Could. Each story maps to a brief requirement (FR-n) where one exists.

### US-1 Register (FR-1, Must)
As a new customer, I want to register so that I get a wallet.
- Given a phone number not yet registered, when I register with valid details, then a customer with level BASIC and a wallet with 0.00 EGP are created.
- Given a phone number already registered, when I register, then the request is rejected with 409 and no second account is created.

### US-2 Upgrade to verified (FR-2, Should)
As an admin, I want to upgrade a customer to VERIFIED so that their limits rise.
- Given a BASIC customer, when an admin marks them VERIFIED, then their daily limit becomes 30,000 EGP from the next payment.
- Given a non-admin user, when they try to upgrade a customer, then the request is rejected with 403.

### US-3 View wallet and history (FR-3, Must)
As a customer, I want to see my available and held balance and my history.
- Given a wallet with 1,000.00 EGP and one payment holding 352.50, when I view my wallet, then available is 647.50 and held is 352.50.
- Given 25 ledger entries, when I request page 1 with size 10, then I get the 10 newest entries with type, amount, reference and timestamp.

### US-4 Top up wallet (FR-4, Must)
As a customer, I want to top up my wallet by simulated card or agent cash.
- Given a valid simulated card top-up of 500.00, when it succeeds, then a TOPUP ledger entry of +500.00 exists and available rises by 500.00.
- Given an agent with float of at least 500.00, when the agent submits a cash top-up of 500.00 for a customer, then the customer is credited and the agent is debited 500.00 in one transaction.
- Given an amount of zero or less, when I top up, then it is rejected with a validation error.

### US-5 Ledger-based balances (FR-5, Must)
As the business, I want every balance change recorded as a ledger entry so that balances are provable.
- Given any operation that changes a balance, when it commits, then at least one LedgerEntry is written in the same database transaction and no balance column is updated directly.
- Given a wallet, when I sum its ledger entries, then the total equals the balance returned by the API.

### US-6 Manage billers (FR-6, Must)
As an admin, I want to add, edit and disable billers and services.
- Given an admin, when they add a biller with a service and its input fields, then it appears in the catalog.
- Given an active biller, when the admin disables it, then new inquiries and payments for it are rejected with reason BILLER_DISABLED and payments already in flight continue.

### US-7 Browse billers (FR-7, Must)
As a customer, I want to see billers and the fields each needs.
- Given active billers, when I list the catalog, then I see each biller, its services, required fields (for example meter number) and min/max amounts.
- Given a disabled biller, when I list the catalog, then it is not shown.

### US-8 Bill inquiry (FR-8, Must)
As a customer, I want to see amount, fee and total before paying.
- Given ElectroCo reports 350.00 due, when I inquire with a valid meter number, then I see amount 350.00, fee 2.50 and total 352.50.
- Given an unknown meter number, when I inquire, then I get a clear BILL_NOT_FOUND error and no payment is created.
- Given the biller is unreachable, when I inquire, then I get BILLER_UNAVAILABLE.

### US-9 Pay a bill (FR-9, Must)
As a customer, I want to pay a bill from my wallet.
- Given enough funds and passing checks, when I pay, then the payment moves Initiated, FundsHeld, SentToBiller and I receive a payment reference.
- Given the biller confirms, when the payment completes, then my wallet is charged amount plus fee and PayLink fee income is credited.
- Given an amount below 5 or above 10,000 EGP, when I pay, then it is Rejected with AMOUNT_OUT_OF_RANGE.

### US-10 Idempotent payments (FR-10, Must)
As a customer on a slow network, I want repeated requests to be safe.
- Given a payment created with idempotency key K, when the same request with K arrives again, then no new payment or ledger entry is created and the original result is returned.
- Given key K reused with a different amount or bill, when it arrives, then it is rejected with 409 IDEMPOTENCY_KEY_REUSED.
- Given two different users send the same key, then two separate payments are created.
- Given the stored result is Rejected, when the same request replays, then Rejected is returned and the client must use a new key to retry.

### US-11 Payment life cycle (FR-11, Must)
As the business, I want only the allowed state transitions.
- Given a payment in Completed, Rejected or Refunded, when any transition is attempted, then it is refused and the state does not change.
- Given a payment in Unknown, when a transition straight to Refunded is attempted, then it is refused (it must go through Failed).
- Given any allowed transition, when it happens, then a PaymentEvent with timestamp and reason is stored.

### US-12 Hold and release funds (FR-12, Must)
As a customer, I want my money reserved before the biller is called and returned if the payment fails.
- Given a payment with total 352.50, when funds are held, then available drops by 352.50 and held rises by 352.50 before any biller call.
- Given the payment becomes Failed, when the hold is released, then held drops by 352.50 and available rises by 352.50.

### US-13 Timeout and retries (FR-13, Must)
As the business, I want silent billers handled safely.
- Given ElectroCo answers after 12 seconds, when the 10-second timeout passes, then the payment becomes Unknown, money stays held and the customer is told it is being processed.
- Given an Unknown payment, when the re-query at 1, 5 or 15 minutes finds the biller confirmed, then it becomes Completed; if the biller refused, it becomes Failed.
- Given three re-queries without a clear answer, when the last one ends, then the payment stays Unknown and waits for reconciliation with no automatic refund.

### US-14 Asynchronous callbacks (FR-14, Must)
As the business, I want TopUpNet callbacks accepted exactly once.
- Given TopUpNet replied "accepted", when its callback says success, then the payment becomes Completed.
- Given the callback "success" arrives twice, when the second arrives, then the payment is not changed again and the duplicate is logged.
- Given a callback with an unknown reference, when it arrives, then it is rejected with 404 and logged.

### US-15 Multiple billers (FR-15, Must)
As the business, I want at least three billers with different formats.
- Given payments to ElectroCo (REST/JSON), AquaCo (SOAP-style XML) and TopUpNet (async REST), when each is paid, then each goes through its own adapter behind one common interface.
- Given AquaCo refuses a payment above the bill amount with an error code, when the response arrives, then the code is mapped to a PayLink reason and the payment becomes Failed.

### US-16 Fees (FR-16, Must)
As the business, I want fees calculated by configurable rules.
- Given electricity or water, when a fee is calculated, then it is 2.50. Given mobile top-up of 100.00 the fee is 1.50; of 20.00 it is 1.00 (minimum).
- Given internet, when the amount is 200.00 the fee is 2.00; when it is 200.01 the fee is 4.00.
- Given a promotion for one biller between start and end dates, when a fee is calculated in that period, then it is 0 for that biller only; outside the period the normal fee applies.

### US-17 Agent payments and commission (FR-17, Should)
As an agent, I want to pay on behalf of a customer and earn commission.
- Given an agent-initiated payment with fee 2.50, when it completes, then the agent's wallet is debited amount plus fee, the customer's wallet is unchanged, and 1.00 (40% of the fee) is credited to the agent's wallet (D-8).
- Given the payment fails, when it is Failed, then no commission is credited.
- Given a promotion makes the fee 0, when the payment completes, then the commission is 0.

### US-18 Limits (FR-18, Must)
As the business, I want limits enforced with clear reasons.
- Given a BASIC customer who has used 4,800.00 today, when they pay 300.00, then it is Rejected with DAILY_LIMIT_EXCEEDED; when they pay 200.00, then it is allowed.
- Given a VERIFIED customer, when their daily total would exceed 30,000.00, then it is Rejected with DAILY_LIMIT_EXCEEDED.

### US-19 Velocity rule (FR-19, Should)
As the business, I want to stop rapid-fire payments.
- Given 5 payment attempts in the last 60 seconds, when a 6th arrives, then it is Rejected and the account is auto-blocked for 10 minutes.
- Given the 10 minutes have passed, when the customer pays again, then it is allowed.

### US-20 Support search (FR-20, Must)
As support, I want to find a payment by reference and see its full history.
- Given a valid reference, when support searches, then they see the payment, all PaymentEvents, ledger entries and biller exchanges.
- Given an unknown reference, when support searches, then they get 404.

### US-21 Block and unblock (FR-21, Should)
As support, I want to block and unblock accounts.
- Given an account blocked by support, when the customer pays, then it is Rejected with ACCOUNT_BLOCKED.
- Given the account is unblocked, when the customer pays, then it is allowed. Both actions are written to the audit log.

### US-22 Notifications (FR-22, Must)
As a customer, I want an SMS and push message about my payment.
- Given a payment is Completed, when it completes, then I receive an SMS and a push with the reference and amount.
- Given a payment is Failed, when it fails, then the message states a clear reason.
- Given a payment becomes Unknown, when it does, then I am told it is being processed.

### US-23 Notification retry (FR-23, Should)
As the business, I want failed messages retried.
- Given the SMS provider is down when a payment completes, when sending fails, then the payment stays Completed, sending is retried 3 times and the notification is finally marked UNDELIVERED.

### US-24 Editable configuration (FR-24, Should)
As an admin, I want to change fees and limits without redeploying.
- Given the basic daily limit is 5,000, when an admin changes it to 6,000, then the next payment uses 6,000 with no restart and the change is audited.

### US-25 Audit log (FR-25, Must)
As an auditor, I want every money movement and admin action recorded.
- Given any ledger entry or admin action, when it is committed, then an AuditLog row with who, when and why is written in the same transaction.
- Given an audit row, when anyone calls the API, then it cannot be edited or deleted.

### US-26 Reconciliation (FR-26, Should)
As support, I want a nightly comparison with settlement files.
- Given a settlement file listing a payment PayLink has as Failed, when reconciliation runs, then the difference is flagged MISMATCH in the report.
- Given an Unknown payment absent from the settlement file, when reconciliation runs, then it becomes Failed, then Refunded when the hold is released.
- Given matching records, when reconciliation runs, then they are counted as MATCHED.

### US-27 Refund a completed payment (FR-27, Could)
As a payer (customer or agent), I want to request a refund and have support approve it.
- Given a Completed payment, when I request a refund, then a Refund in PENDING is created and no money moves.
- Given support approves it, when approval is saved, then compensating ledger entries return amount plus fee to the payer (customer or agent), any commission is reversed and the payment state stays Completed (see D-9).

### US-28 Daily totals (FR-28, Could)
As an admin, I want daily totals.
- Given a day with payments, when I request totals, then I see payment count and amount, fees earned, commissions paid and failures per biller.

### US-29 Authentication and roles (extra, Must)
As the system, I want users authenticated and role-checked.
- Given valid credentials, when I log in, then I receive a token carrying my role.
- Given a customer token, when I call an admin endpoint, then I get 403.

### US-30 Payment status (extra, Must)
As a customer, I want to check a payment's status.
- Given an Unknown payment, when I fetch it, then I see status PROCESSING and a message, not a failure.
- Given another customer's payment reference, when I fetch it, then I get 404.

### US-31 Concurrent payments (extra, Must; hard case 4)
As the business, I want the balance never negative.
- Given a wallet with available 400.00, when two payments of total 352.50 arrive at the same moment, then exactly one reaches FundsHeld and the other is Rejected with INSUFFICIENT_FUNDS, and available is never below 0.

### US-32 Automatic refund of failed payments (extra, Must; hard case 3)
As a customer, I want my money back when the biller refuses.
- Given AquaCo refuses with an error code, when the payment becomes Failed, then the hold is released, the payment becomes Refunded and I get an SMS with a clear reason.

### US-33 Biller isolation (extra, Should)
As the business, I want one biller's outage not to block others.
- Given the AquaCo mock is down, when customers pay ElectroCo, then their payments still complete normally.

Total: 33 stories (28 from the brief + 5 extra).

## 5. Non-functional requirements (measurable)

| ID | Quality | Target | How measured |
|---|---|---|---|
| NFR-1 | Correctness | 0 double charges and 0 negative balances in the duplicate and concurrency tests (at least 1,000 concurrent requests across 50 wallets) | Automated test, run in CI. Tests use a config override for the daily and velocity limits, or enough accounts, so the limits under test do not reject the load |
| NFR-2 | Performance | 100 payments/s sustained for 60 s against mock billers; PayLink-side p95 latency under 300 ms (biller delay excluded) | Load test report (k6 or autocannon). At 5 payments/min per account the test needs at least 1,200 accounts; use a config override or that many accounts |
| NFR-3 | Resilience | With AquaCo mock down, ElectroCo success rate at least 99% and p95 latency not more than 20% worse | Fault-injection test |
| NFR-4 | Modifiability | Adding a biller changes 0 files outside the Biller Integration module and configuration | `git diff --stat` shown in report |
| NFR-5 | Auditability | 100% of ledger entries and admin actions have an AuditLog row (who, when, why) | Test comparing counts |
| NFR-6 | Testability | At least 70% line coverage on domain logic, build fails below that | Jest coverage in CI |
| NFR-7 | Deployability | `docker compose up` gives a healthy stack (`/health` returns 200) within 60 s on a clean clone; rollback in under 5 minutes | CI health check, documented steps |
| NFR-8 | Configurability | Fee and limit changes apply within 60 s with no redeploy | Integration test |

## 6. Ambiguities found, questions, and decisions

| # | Question / ambiguity | Decision | Why |
|---|---|---|---|
| D-1 | Does the daily limit count in-flight payments? | Count bill amounts of payments in FundsHeld, SentToBiller, Unknown and Completed; not Failed, Rejected or Refunded. For agent-initiated payments the same rule applies to the agent's own configurable daily limit (D-8) | Held money may still be spent; failed money is returned |
| D-2 | When does "daily" reset? | Midnight Africa/Cairo time | Users are in Egypt |
| D-3 | Do limits and min/max include the fee? | No, they apply to the bill amount only | The brief states limits on payments, fees are separate |
| D-4 | Do rejected attempts count in the velocity rule? | Yes, every new attempt counts; replays with the same idempotency key do not | Protects against rapid-fire probing |
| D-5 | Velocity block vs support block | Two block types: AUTO (expires after 10 min) and MANUAL (stays until support unblocks) | Different lifetimes |
| D-6 | Is the fee fixed at inquiry time? | Yes. The inquiry stores amount and fee, valid 10 minutes (configurable); payment uses that snapshot | Customer pays what they saw |
| D-7 | Commission when a promotion makes the fee 0? | Commission is 40% of the fee actually charged, so 0 | Matches the stated rule |
| D-8 | How does an agent payment work with cash? | An agent-initiated payment is debited from the agent's wallet; the customer's wallet is not charged. Commission is still 40% of the fee, credited on completion. Agents are created VERIFIED (D-19), have one wallet, and "float" means that wallet's available balance. Their daily limit is configurable (default 30,000 EGP) and their velocity setting is configurable (default: no velocity rule for agents) | Keeps the cash movement in one wallet; since `payer_wallet_id` makes the agent the payer, the limits must be defined for agents too |
| D-9 | Completed is final, but FR-27 refunds completed payments | Model FR-27 as a separate Refund record with compensating ledger entries that return amount plus fee to the payer (customer or agent) and reverse the 40% commission; the payment stays Completed. If the agent's available balance cannot cover the reversal, block the refund and surface it to support | Respects the life cycle table and the zero-negative-balance rule |
| D-10 | Can the customer cancel an Unknown payment? | No; money stays held until the biller answers or reconciliation decides | Brief forbids refunding when unsure |
| D-11 | TopUpNet replies "accepted" but the life cycle has no pending state | Payment stays SentToBiller until the callback; if no callback in 30 min (configurable), it becomes Unknown | The 10 s timeout does not fit async billers |
| D-12 | What if no settlement file arrives for an Unknown payment? | It stays Unknown and a support alert is raised; no automatic refund | Never refund unless sure |
| D-13 | NetCo has no live inquiry | Optional. The adapter interface marks inquiry as an optional capability; NetCo is designed but built only if time allows | Brief says NetCo is optional |
| D-14 | Idempotency key scope | Unique per requester: `UNIQUE(initiated_by_user_id, idempotency_key)` on `Payment`, with a hash of the request stored on the same row. Same requester, same key and same body returns the stored result (including a stored Rejected result). Same key with a different body returns 409 IDEMPOTENCY_KEY_REUSED. A different requester may reuse the same key string. A key is used up only once a Payment row exists, so a 400 validation error does not consume it | The requester may be a customer or an agent (D-8), and one user's key must never block or reveal another user's payment. The database constraint settles the race: one of two identical inserts fails and that request returns the first result |
| D-15 | Money precision and rounding | `NUMERIC(18,2)` in the database, decimal type in code; percentage fees rounded half-up to 2 decimals, and commission rounded half-up to 2 decimals (40% of fee 2.26 is 0.904, credited as 0.90); EGP only; piaster conversion only inside the ElectroCo v2 adapter | No floating point; exact to the piaster, which is the smallest EGP unit |
| D-16 | Are Rejected payments stored? | Yes, with reason | Needed for velocity rule, support and audit |
| D-17 | How are fee income and agent commission recorded? | Double-entry ledger with system accounts (FEE_INCOME, BILLER_CLEARING) alongside customer and agent wallets | Every movement balances and is auditable |
| D-18 | Roles | One `User` table with role CUSTOMER, AGENT, SUPPORT or ADMIN | Simple and enough for the brief |
| D-19 | Who verifies a customer? | Admin (simulated verification). Agents are created VERIFIED | Brief gives no process; agents need the higher limit from D-8 |
| D-20 | Should the customer be told about Unknown? | Yes, one message that the payment is being processed | Hard case 2 requires it |

D-8, D-9 and D-11 are decisions made where the brief is silent.

## 7. Hard cases to stories to tests

| Hard case (brief 2.7) | Stories | Automated test (Phase 2) |
|---|---|---|
| 1 Duplicate request | US-10 | Same key twice gives one charge |
| 2 ElectroCo takes 12 s | US-13, US-22 | Payment Unknown, funds held |
| 3 AquaCo refuses | US-15, US-32 | Failed, hold released, SMS reason |
| 4 Concurrent payments | US-31 | One succeeds, one Rejected |
| 5 SMS provider down | US-23 | Completed, then UNDELIVERED |
| 6 Duplicate callback | US-14 | Completed once, duplicate logged |
| 7 Settlement mismatch | US-26 | Flagged in report |
| 8 New biller added | US-15, NFR-4 | Diff touches only integration and config |
