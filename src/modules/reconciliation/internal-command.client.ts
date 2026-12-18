export const INTERNAL_COMMAND_CLIENT = Symbol('INTERNAL_COMMAND_CLIENT');

export type ReconciliationBillerOutcome = 'CONFIRMED' | 'REFUSED' | 'TIMEOUT';

export interface InternalCommandRequest {
  reference: string;
  outcome: ReconciliationBillerOutcome;
  reason: string;
}

export interface InternalCommandResult {
  applied: boolean;
  reference: string;
  state: string;
}

/**
 * Command back to the monolith (ADR-0002): the worker never writes payment
 * or ledger tables. The monolith runs ApplyBillerResult in its own
 * transaction after verifying the shared secret.
 */
export interface InternalCommandClient {
  applyBillerResult(request: InternalCommandRequest): Promise<InternalCommandResult>;
}
