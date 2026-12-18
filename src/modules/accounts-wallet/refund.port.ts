export const REFUND_PORT = Symbol('REFUND_PORT');

export interface RequestRefundParams {
  paymentId: string;
  requestedByUserId: string;
  amount: string;
  fee: string;
  reason?: string | null;
}

export interface RefundView {
  id: string;
  paymentId: string;
  requestedByUserId: string;
  decidedByUserId: string | null;
  status: string;
  amount: string;
  feeAmount: string;
  reason: string | null;
  createdAt: Date;
  decidedAt: Date | null;
}

/**
 * Accounts & Wallet owns the refund record and all compensating money
 * movement (ADR-0003, D-9). Payment Processing and Support call this port;
 * they never read or write the refunds table directly.
 */
export interface RefundPort {
  requestRefund(params: RequestRefundParams): Promise<RefundView>;
  approveRefund(
    refundId: string,
    decidedByUserId: string,
  ): Promise<RefundView>;
  rejectRefund(
    refundId: string,
    decidedByUserId: string,
    reason?: string | null,
  ): Promise<RefundView>;
  getRefund(refundId: string): Promise<RefundView | null>;
}
