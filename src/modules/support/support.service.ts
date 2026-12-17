import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { AccountsWalletService } from '../accounts-wallet/accounts-wallet.service';
import { BillerIntegrationService } from '../biller-integration/biller-integration.service';
import { PaymentProcessingService } from '../payment-processing/payment-processing.service';
import {
  AUDIT_READ_PORT,
  AuditReadPort,
} from '../platform/audit/audit-read.port';

@Injectable()
export class SupportService {
  constructor(
    private readonly payments: PaymentProcessingService,
    private readonly wallets: AccountsWalletService,
    private readonly billerIntegration: BillerIntegrationService,
    @Inject(AUDIT_READ_PORT)
    private readonly auditRead: AuditReadPort,
  ) {}

  /** US-20: full history for a payment reference, or 404 when unknown. */
  async searchPayment(reference: string) {
    const history = await this.payments.getPaymentHistoryByReference(reference);
    if (!history) {
      throw new NotFoundException('Payment not found');
    }
    const [ledgerEntries, billerExchanges] = await Promise.all([
      this.wallets.listLedgerEntriesForPayment(history.payment.id),
      this.billerIntegration.listAttemptsForPayment(history.payment.id),
    ]);
    return {
      payment: history.payment,
      events: history.events,
      ledgerEntries,
      billerExchanges,
    };
  }

  /** US-25: read-only audit log view; no edit/delete path exists. */
  listAuditLogs() {
    return this.auditRead.list();
  }
}
