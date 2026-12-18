import { timingSafeEqual } from 'node:crypto';
import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  Param,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PaymentProcessingService } from './payment-processing.service';

const OUTCOMES = ['CONFIRMED', 'REFUSED', 'TIMEOUT'] as const;

function secretsMatch(provided: string, expected: string): boolean {
  const left = Buffer.from(provided, 'utf8');
  const right = Buffer.from(expected, 'utf8');
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/**
 * Internal reconciliation command (ADR-0002): POST
 * /internal/payments/{reference}/biller-result, protected by the shared
 * secret header and excluded from the public OpenAPI document. The monolith
 * executes ApplyBillerResult in its own transaction; the worker never writes
 * payment or ledger tables.
 */
@Controller('internal/payments')
export class InternalPaymentsController {
  constructor(
    private readonly paymentsService: PaymentProcessingService,
    private readonly config: ConfigService,
  ) {}

  @Post(':reference/biller-result')
  @HttpCode(200)
  async applyBillerResult(
    @Param('reference') reference: string,
    @Headers('x-internal-secret') secret: string | undefined,
    @Body() body: Record<string, unknown>,
  ) {
    const expected = this.config.get<string>('INTERNAL_COMMAND_SECRET');
    if (
      !expected ||
      typeof secret !== 'string' ||
      !secretsMatch(secret, expected)
    ) {
      throw new UnauthorizedException('Invalid internal command secret');
    }

    const rawOutcome = String(body?.outcome ?? '').trim();
    if (!OUTCOMES.includes(rawOutcome as (typeof OUTCOMES)[number])) {
      throw new BadRequestException(
        'outcome must be CONFIRMED, REFUSED or TIMEOUT',
      );
    }
    const outcome = rawOutcome as (typeof OUTCOMES)[number];
    const reason =
      typeof body?.reason === 'string' && body.reason.trim()
        ? body.reason.trim()
        : 'reconciliation resolution';

    const result = await this.paymentsService.resolveBillerResultFromReconciliation({
      reference,
      outcome,
      reason,
      actorUserId: null,
    });
    return {
      applied: result.applied,
      reference,
      state: result.payment.state,
    };
  }
}
