# Pattern catalogue

Five design patterns from the final codebase. Each entry shows the problem, the code before the pattern, the AI refactoring prompt and answer, a critique (what was wrong, unnecessary or risky), the final code, and the folder where it lives. A **Factory** companion to the Adapter pattern is described inside entry 1, so the codebase actually has six patterns in five entries.

All snippets are taken from the repository history. Commit hashes are real and can be inspected with `git show <hash>`.

## Pattern-to-folder table

| Pattern | Main code | Tests |
| --- | --- | --- |
| Adapter (with Factory) | `src/modules/biller-integration/biller-gateway.ts`, `biller-gateway.factory.ts`, `electroco/`, `aquaco/`, `topupnet/` | `electroco/electroco-v1.adapter.spec.ts`, `electroco/electroco-v2.adapter.spec.ts`, `aquaco/aquaco.adapter.spec.ts`, `topupnet/topupnet.adapter.spec.ts` |
| Strategy | `src/modules/fees/strategies/` | `src/modules/fees/fees.service.spec.ts`, `fees.integration.spec.ts` |
| State | `src/modules/payment-processing/payment-states.ts` | `src/modules/payment-processing/payment-processing.integration.spec.ts`, `inquiry-pay.integration.spec.ts` |
| Chain of Responsibility | `src/modules/fraud/rules/` | `src/modules/fraud/rules/fraud-rules.spec.ts`, `fraud.integration.spec.ts` |
| Observer | `src/modules/notifications/notifications.service.ts`, `notification-sender.port.ts` | `src/modules/notifications/notifications.integration.spec.ts` |

## 1. Adapter and Factory — Biller Integration

**Problem.** Each biller has a different contract: ElectroCo v1 is REST/JSON, ElectroCo v2 uses different field names, piaster amounts and HMAC signatures, AquaCo is SOAP-style XML, and TopUpNet is asynchronous with a callback. Payment Processing must not know any of these wire formats, and a new biller or a contract change (the ElectroCo v2 change request) must stay inside Biller Integration.

**Code before.** Before T10 there was no biller call. `PaymentProcessingService.pay()` created the payment in `Initiated` and returned (commit `bffda09~1`):

```ts
const created = await this.dataSource.transaction(async (manager) => {
  const repo = manager.getRepository(Payment);
  const payment = await repo.save(repo.create({
    reference: `PAY-${randomUUID()}`,
    // ...
    state: PaymentState.Initiated,
  }));
  // audit only
  return payment;
});
return this.toPaymentStatusView(created);
```

Adding a biller directly here would put HTTP calls, XML parsing, signatures and biller error codes into Payment Processing. The first Factory cut (`1a1fd72`) also supported only ElectroCo and rejected every other code.

**AI prompt and answer** (prompt log, 2026-12-17, T10):

> "Implement issue #20 (T10): independent mocks compose service with account-ref controls and ElectroCo v1 adapter behind BillerGateway; ... Adapter and Factory patterns; TDD at the inquiry/pay seams."

Answer: added the `BillerGateway` port, `ElectroCoV1Adapter`, `BillerGatewayFactory` and the `mocks/` service; later tickets added AquaCo (`a8ed79f`), TopUpNet (`63638ba`) and ElectroCo v2 (`4d06864`) without changing Payment Processing.

**Critique.**
- Accepted: the port + factory shape is right. Payment Processing calls `gateways.forBiller(biller.code)` and gets a `BillerGateway`; all biller-specific mapping lives in the adapter.
- Fixed: the first T10 cut did not record biller attempts or reject a disabled biller on pay; commit `406a454` added `PaymentAttemptService`, a disabled-biller guard and typed inquiry errors.
- Rejected as speculative: adding an `ElectroCoV2Adapter` stub or a generic adapter registry before the v2 ticket (prompt log, T10 AI refactor).
- Risky and deferred: moving settlement into the global `applyBillerResult` path would have broken callers with no hold; it stayed in the pay/callback paths.

**Final code.**

```ts
// src/modules/biller-integration/biller-gateway.ts
export interface BillerGateway {
  inquire(request: BillerInquiryRequest): Promise<BillerInquiryResult>;
  pay(request: BillerPayRequest): Promise<BillerPayOutcome>;
  requery(request: BillerRequeryRequest): Promise<BillerPayOutcome>;
  fetchSettlement?(date: string): Promise<SettlementRecord[]>;
}
```

```ts
// src/modules/biller-integration/biller-gateway.factory.ts
export class BillerGatewayFactory {
  forBiller(billerCode: string): BillerGateway {
    const code = String(billerCode ?? '').trim().toUpperCase();
    if (code === 'ELECTROCO') {
      const version = String(this.options.electrocoApiVersion ?? 'v1').trim().toLowerCase();
      if (version === 'v1') return new ElectroCoV1Adapter({ /* baseUrl, timeoutMs */ });
      if (version === 'v2') return new ElectroCoV2Adapter({ /* baseUrl, timeoutMs, hmacSecret */ });
      throw new BadRequestException(`Unsupported ElectroCo API version: ${this.options.electrocoApiVersion}`);
    }
    if (code === 'AQUACO') return new AquaCoAdapter({ /* baseUrl, timeoutMs */ });
    if (code === 'TOPUPNET') return new TopUpNetAdapter({ /* baseUrl, timeoutMs, callbackUrl */ });
    throw new BadRequestException(`Unsupported biller code: ${billerCode}`);
  }
}
```

**Factory companion.** The factory is the creational half of this entry: callers never construct an adapter themselves, the ElectroCo API version is chosen in one place, and the v2 change stayed inside `electroco/**`, config and `mocks/`.

**Folder mapping.** `src/modules/biller-integration/` (`biller-gateway.ts`, `biller-gateway.factory.ts`, `electroco/`, `aquaco/`, `topupnet/`).

## 2. Strategy — Fees and Commissions

**Problem.** Fee rules have four calculation types (FIXED, PERCENT, TIERED, PROMOTION). The plain implementation kept the whole calculation in one `switch` inside `FeesService.calculateFee()`, so every new rule type edited the same method and the method mixed rule ordering with rule math.

**Code before** (`8bec36b~1`, `src/modules/fees/fees.service.ts`):

```ts
switch (rule.ruleType) {
  case FeeRuleType.FIXED: {
    if (rule.fixedFee === null) throw new BadRequestException(...);
    return normalizeMoney(rule.fixedFee);
  }
  case FeeRuleType.PERCENT: {
    if (rule.percent === null) throw new BadRequestException(...);
    const computed = percentOfCents(amountCents, rule.percent);
    const minimum = rule.minFee === null ? 0n : moneyToCents(rule.minFee);
    return centsToMoney(computed > minimum ? computed : minimum);
  }
  case FeeRuleType.TIERED: { /* ... */ }
  case FeeRuleType.PROMOTION: return '0.00';
  default: throw new BadRequestException(...);
}
```

**AI prompt and answer** (prompt log, 2026-12-17, T08):

> "Refactor plain fee if/switch into Strategy classes per rule type (FIXED/PERCENT/TIERED/PROMOTION) without behavior change."

Answer: added `FeeRuleStrategy`, four stateless strategy classes and `FeeRuleStrategyRegistry`; `FeesService` keeps rule selection and delegates calculation (commit `8bec36b`).

**Critique.**
- Fixed: the first draft used `-1` as the "promotion does not apply" sentinel, which collides with a real 0-cent fee. It is now `null` for no match and `0n` for a waiver.
- Unnecessary and rejected: registering each stateless strategy as a Nest provider broke the committed `new FeesService(repo)` unit setup; a small registry factory inside the service is enough.
- Risky and fixed: a string enum for `ruleType` rejected the existing integration test literal `'PROMOTION'`; a const-object union with the same runtime values fixed it.
- Kept: promotion-before-category ordering stays in `FeesService` because it is ordering policy, not rule-type behaviour. Money stays string / bigint cents with no floats.

**Final code.**

```ts
// src/modules/fees/strategies/fee-rule.strategy.ts
export interface FeeRuleStrategy {
  readonly ruleType: FeeRuleType;
  calculate(rule: FeeRule, context: FeeContext): bigint | null;
}
```

```ts
// src/modules/fees/strategies/fee-strategy-registry.ts
export class FeeRuleStrategyRegistry {
  private readonly strategies = new Map<FeeRuleType, FeeRuleStrategy>();
  constructor(strategies: FeeRuleStrategy[]) {
    for (const strategy of strategies) this.strategies.set(strategy.ruleType, strategy);
  }
  get(ruleType: FeeRuleType): FeeRuleStrategy { /* throws BadRequest on miss */ }
}
export function createFeeRuleStrategyRegistry(): FeeRuleStrategyRegistry {
  return new FeeRuleStrategyRegistry([
    new FixedFeeStrategy(), new PercentFeeStrategy(),
    new TieredFeeStrategy(), new PromotionFeeStrategy(),
  ]);
}
```

`FeesService.calculateFee()` now ends with `this.strategies.get(rule.ruleType).calculate(rule, context)`.

**Folder mapping.** `src/modules/fees/strategies/` (interface, four strategies, registry) with `src/modules/fees/fees.service.ts` as the caller.

## 3. State — Payment Lifecycle

**Problem.** A payment has eight states and exactly nine allowed transitions. The state machine lived in a constant table and an outcome `switch` inside `PaymentProcessingService`, so the service knew the transition graph and the state classes did not exist.

**Code before** (`d8874c6~1`, `payment-processing.service.ts` and `payment-states.ts`):

```ts
export const ALLOWED_TRANSITIONS: Record<PaymentState, PaymentState[]> = {
  [PaymentState.Initiated]: [PaymentState.FundsHeld, PaymentState.Rejected],
  [PaymentState.FundsHeld]: [PaymentState.SentToBiller],
  // ... 9 transitions in total
};

let target: PaymentState;
switch (params.outcome) {
  case 'CONFIRMED': target = PaymentState.Completed; break;
  case 'REFUSED': target = PaymentState.Failed; break;
  case 'TIMEOUT': target = PaymentState.Unknown; break;
  default: throw new BadRequestException(`Unknown biller outcome: ${params.outcome}`);
}
if (!ALLOWED_TRANSITIONS[payment.state].includes(target)) {
  return { applied: false, payment };
}
```

**AI prompt and answer** (prompt log, 2026-12-17, T06):

> "Refactor the plain transition switch into State pattern classes, one per payment state, without changing observable behavior; keep ApplyBillerResult idempotence and transaction boundaries."

Answer: replaced the table and switch with eight one-per-state handlers behind `PaymentStateHandler` plus `handlerFor()` (commit `d8874c6`). `transition()` and `applyBillerResult()` ask the current state for legal targets; `ALLOWED_TRANSITIONS` and `TERMINAL_STATES` are now derived from the handlers.

**Critique.**
- Fixed: the first cut lost the `BadRequestException` for an unrecognised biller outcome (the switch's default guard disappeared). The shared base handler now validates the outcome before checking allowed targets.
- Fixed: hand-written constants duplicated the handlers; they are derived from `handlerFor()` so they cannot drift.
- Rejected as risky: giving state classes their own DB writes or dependency injection would move the `FOR UPDATE` lock and the one-transaction `PaymentEvent` / audit boundary out of the service for no behaviour gain.
- Kept: the three terminal states, the `Unknown -> Failed -> Refunded` route and the refusal wording stayed identical; the full Jest suite passed after the refactor.

**Final code.**

```ts
// src/modules/payment-processing/payment-states.ts
export interface PaymentStateHandler {
  readonly state: PaymentState;
  allowedTargets(): readonly PaymentState[];
  targetForOutcome(outcome: BillerOutcome): PaymentState | null;
}

export class SentToBillerState extends BasePaymentState {
  constructor() {
    super(PaymentState.SentToBiller, [
      PaymentState.Completed, PaymentState.Failed, PaymentState.Unknown,
    ]);
  }
}

export function handlerFor(state: PaymentState): PaymentStateHandler { /* ... */ }
```

`PaymentProcessingService` now uses `handlerFor(payment.state).targetForOutcome(params.outcome)` and `handlerFor(from).allowedTargets().includes(to)`.

**Folder mapping.** `src/modules/payment-processing/payment-states.ts` with `payment-processing.service.ts` as the caller.

## 4. Chain of Responsibility — Fraud Checks

**Problem.** Fraud checks are four independent rules in a fixed order: blocked account, amount range, daily limit, velocity. The plain implementation put all checks and the velocity auto-block in one long `if` chain in `FraudService.evaluateWithManager()`, so each rule could not be tested alone and adding a rule meant editing the same method.

**Code before** (`8314f39~1`, `src/modules/fraud/fraud.service.ts`):

```ts
if (activeBlock) return { allowed: false, reason: 'ACCOUNT_BLOCKED' };
if (amountCents < min || amountCents > max) return { allowed: false, reason: 'AMOUNT_OUT_OF_RANGE' };
if (moneyToCents(usedToday) + amountCents > limitCents) {
  return { allowed: false, reason: 'DAILY_LIMIT_EXCEEDED' };
}
if (maxAttempts > 0) {
  const priorAttempts = await this.history.countAttemptsSince(...);
  if (priorAttempts >= maxAttempts) {
    const block = await this.createBlock(manager, { /* AUTO block */ });
    await this.audit.record(manager, { /* ... */ });
    return { allowed: false, reason: 'VELOCITY_LIMIT_EXCEEDED' };
  }
}
return { allowed: true };
```

**AI prompt and answer** (prompt log, 2026-12-17, T11):

> "Refactor the plain fraud if-chain into Chain of Responsibility rule classes without changing behavior; keep config/limit logic and the transaction boundary."

Answer: added `AbstractFraudRule` and four pure rules (`BlockedAccountRule`, `AmountRangeRule`, `DailyLimitRule`, `VelocityRule`) linked by `buildFraudChain()` in the documented order. The service gathers the facts once into `FraudRuleContext` and passes `recordAutoBlock` inside the caller's transaction (commit `8314f39`).

**Critique.**
- Fixed: the first draft put `account_blocks` queries and the auto-block insert inside each rule, which coupled rules to TypeORM and risked a block committed in a different transaction from the payment rejection. All I/O moved to the service; rules receive facts and a transaction-bound callback.
- Rejected as unnecessary: registering each stateless rule as a Nest provider (no dependencies to inject).
- Risky and accepted: the service now reads both history counts up front even when an earlier rule short-circuits (one or two extra reads on rejected payments) to keep rules pure and chain order identical.
- Verified: same reasons, order, config fallbacks and audit rows; new unit tests cover each rule, boundary values, the agent velocity opt-out and chain order.

**Final code.**

```ts
// src/modules/fraud/rules/fraud-rule.ts
export abstract class AbstractFraudRule implements FraudRule {
  private nextRule: FraudRule | null = null;
  setNext(rule: FraudRule): FraudRule { this.nextRule = rule; return rule; }
  async handle(context: FraudRuleContext): Promise<FraudDecision> {
    const reason = await this.evaluate(context);
    if (reason) return { allowed: false, reason };
    return this.nextRule ? this.nextRule.handle(context) : { allowed: true };
  }
  protected abstract evaluate(context: FraudRuleContext): Promise<FraudRejectionReason | null>;
}
```

```ts
// src/modules/fraud/rules/fraud-rule-chain.ts
export function buildFraudChain(): FraudRule {
  const blockedAccount = new BlockedAccountRule();
  blockedAccount
    .setNext(new AmountRangeRule())
    .setNext(new DailyLimitRule())
    .setNext(new VelocityRule());
  return blockedAccount;
}
```

```ts
// src/modules/fraud/rules/velocity.rule.ts
export class VelocityRule extends AbstractFraudRule {
  protected async evaluate(context: FraudRuleContext) {
    const maxAttempts = context.limits.velocityMaxAttempts;
    if (maxAttempts <= 0 || context.priorAttempts < maxAttempts) return null;
    await context.recordAutoBlock();
    return 'VELOCITY_LIMIT_EXCEEDED';
  }
}
```

**Folder mapping.** `src/modules/fraud/rules/` (base rule, four rules, chain builder) with `src/modules/fraud/fraud.service.ts` as the caller.

## 5. Observer — Notifications

**Problem.** One payment event fans out to SMS and push. The plain implementation looped over channels and called `sender.send()` directly inside `deliverWithRetry`, so delivery was mixed with channel fan-out and adding a channel touched the retry code.

**Code before** (`d383eaa~1`, `src/modules/notifications/notifications.service.ts`):

```ts
for (const channel of [NotificationChannel.SMS, NotificationChannel.PUSH]) {
  await this.deliverWithRetry({ channel, target, message, payload });
}

private async deliverWithRetry(params: { channel: NotificationChannel; /* ... */ }) {
  // ...
  for (let attempt = notification.attemptCount; attempt < MAX_ATTEMPTS; attempt += 1) {
    await this.sender.send({ channel, target, message, /* ... */ });
  }
}
```

**AI prompt and answer** (prompt log, 2026-12-18, T17):

> "Implement issue #27 (T17 notifications). ... Refactor dispatch to an explicit Observer list (per-channel observers) behind the sender port."

Answer: added a worker-side Notifications consumer with retries and persisted rows, then changed `NotificationsService` to build an observer list per channel; `handleEnrichedEvent` notifies observers and `deliverWithRetry` takes an observer (commit `d383eaa`).

**Critique.**
- Fixed after review: a missing `notification_target` was silently dropped but acked; it now records SMS/PUSH rows as `UNDELIVERED`. Attempts are persisted before the external send and `last_error` is capped at 500 characters.
- Unnecessary for now: making each observer a Nest provider; observers are built in memory to avoid extra DI wiring. The critique records that with only SMS and PUSH the Observer indirection is slight, but it makes channel fan-out explicit and extensible.
- Kept: attempt idempotency by `(event_id, channel)` and three retries before `UNDELIVERED`; the small no-backoff immediate retry note was left unchanged to keep scope small.

**Final code.**

```ts
// src/modules/notifications/notifications.service.ts
interface NotificationObserver {
  channel: NotificationChannel;
  notify: (params: { target: string; message: string; payload: OutboxEventPayload }) => Promise<void>;
}

this.observers = [NotificationChannel.SMS, NotificationChannel.PUSH].map((channel) => ({
  channel,
  notify: async ({ target, message, payload }) =>
    sender.send({ channel, target, message,
      paymentReference: payload.payment_reference, eventId: payload.event_id }),
}));

for (const observer of this.observers) {
  await this.deliverWithRetry(observer, { target, message, payload });
}
```

**Folder mapping.** `src/modules/notifications/` (`notifications.service.ts`, `notification-sender.port.ts`, `notifications-consumer.service.ts`).

## Summary

| Pattern | Before | After | Main gain |
| --- | --- | --- | --- |
| Adapter (+ Factory) | no biller port; biller code would sit in Payment Processing | `BillerGateway` port + adapters + factory | new biller / v2 change confined to Biller Integration |
| Strategy | one `switch` in `FeesService` | four strategy classes + registry | rule math is separate and unit-testable |
| State | transition table + outcome `switch` | one handler per state | each state owns its legal transitions |
| Chain of Responsibility | one long if-chain in `FraudService` | four pure rules linked in order | rules independent, order and transaction preserved |
| Observer | channel loop calling sender directly | observer list per channel | channel fan-out explicit and extensible |
