import { performance } from 'node:perf_hooks';
import { startMockBillers, type RunningMockBillers } from '../../testing/mock-billers';
import { BillerGatewayFactory } from './biller-gateway.factory';
import type { BillerGateway } from './biller-gateway';

/**
 * NFR-3 (issue #69): a biller outage must not stop payments to other billers.
 * The mock platform exposes AquaCo failure control by account ref: any ref
 * containing DOWN returns HTTP 500. We keep ElectroCo on a healthy meter while
 * an AquaCo request fails alongside every ElectroCo call, then compare the
 * ElectroCo success rate and p95 latency with a no-outage baseline.
 */
describe('biller isolation (NFR-3 fault injection)', () => {
  const SAMPLES = 200;
  const WARMUP = 20;
  let mockBillers: RunningMockBillers;
  let electroco: BillerGateway;
  let aquaco: BillerGateway;

  beforeAll(async () => {
    mockBillers = await startMockBillers();
    const factory = new BillerGatewayFactory({
      electrocoBaseUrl: mockBillers.baseUrl,
      aquacoBaseUrl: mockBillers.baseUrl,
      electrocoApiVersion: 'v1',
    });
    electroco = factory.forBiller('ELECTROCO');
    aquaco = factory.forBiller('AQUACO');
    for (let i = 0; i < WARMUP; i += 1) {
      await electroco.inquire({ accountRef: 'METER-001' });
    }
  });

  afterAll(async () => {
    await mockBillers?.stop();
  });

  function percentile(values: number[], fraction: number): number {
    const sorted = [...values].sort((left, right) => left - right);
    const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1);
    return sorted[index];
  }

  async function measure(outage: boolean) {
    const latencies: number[] = [];
    let electrocoSuccesses = 0;
    let aquacoFailures = 0;
    let aquacoSuccesses = 0;

    for (let i = 0; i < SAMPLES; i += 1) {
      // Keep the same concurrent AquaCo load in both runs; only its outcome
      // changes from success to DOWN/500, so the comparison isolates failure
      // handling rather than the cost of concurrency itself.
      const aquacoResult: Promise<boolean> = aquaco
        .inquire({ accountRef: outage ? `DOWN-${i}` : 'WATER-001' })
        .then(
          () => true,
          () => false,
        );

      const started = performance.now();
      try {
        const result = await electroco.inquire({ accountRef: 'METER-001' });
        if (result.amount === '350.00') electrocoSuccesses += 1;
      } catch {
        // Counted as an ElectroCo failure by the assertion below.
      }
      latencies.push(performance.now() - started);

      const succeeded = await aquacoResult;
      if (succeeded) aquacoSuccesses += 1;
      else aquacoFailures += 1;
    }

    return {
      successRate: electrocoSuccesses / SAMPLES,
      p95: percentile(latencies, 0.95),
      aquacoFailures,
      aquacoSuccesses,
    };
  }

  it('keeps ElectroCo success >=99% and p95 within 20% while AquaCo is down', async () => {
    const baseline = await measure(false);
    const withOutage = await measure(true);

    expect(baseline.aquacoSuccesses).toBe(SAMPLES);
    expect(withOutage.aquacoFailures).toBe(SAMPLES);
    expect(withOutage.successRate).toBeGreaterThanOrEqual(0.99);
    expect(withOutage.p95).toBeLessThanOrEqual(baseline.p95 * 1.2);
  }, 60000);

  it('maps a DOWN AquaCo response to BillerUnavailableError', async () => {
    await expect(
      aquaco.inquire({ accountRef: 'DOWN-ACCOUNT' }),
    ).rejects.toMatchObject({ code: 'BILLER_UNAVAILABLE' });
  });
});
