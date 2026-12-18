import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PaymentProcessingService } from './payment-processing.service';

// Enabled by default so due Unknown payments are re-queried in every
// deployment. Set PAYMENT_REQUERY_POLL_MS=0 to disable the poller.
const DEFAULT_POLL_MS = 60_000;

@Injectable()
export class PaymentRequeryPoller implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PaymentRequeryPoller.name);
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly payments: PaymentProcessingService) {}

  onModuleInit(): void {
    const pollMs = Number(process.env.PAYMENT_REQUERY_POLL_MS ?? DEFAULT_POLL_MS);
    if (!Number.isFinite(pollMs) || pollMs <= 0) return;
    this.timer = setInterval(() => {
      void this.payments.processDueRequeries().catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        this.logger.warn(`requery poll failed: ${message}`);
      });
    }, pollMs);
    this.timer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}
