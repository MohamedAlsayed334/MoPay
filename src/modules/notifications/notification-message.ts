import type { OutboxEventPayload } from '../payment-processing/outbox-event.entity';

export function renderNotificationMessage(payload: OutboxEventPayload): string | null {
  const ref = payload.payment_reference;
  const amount = payload.amount;

  switch (payload.state) {
    case 'Completed':
      return `Payment ${ref} for ${amount} EGP completed successfully.`;
    case 'Failed': {
      const reason = payload.reason ?? 'payment failed';
      return `Payment ${ref} for ${amount} EGP failed: ${reason}.`;
    }
    case 'Refunded': {
      const reason = payload.reason ?? 'payment refunded';
      return `Payment ${ref} for ${amount} EGP refunded: ${reason}.`;
    }
    case 'Unknown':
      return `Payment ${ref} for ${amount} EGP is being processed.`;
    default:
      return null;
  }
}
