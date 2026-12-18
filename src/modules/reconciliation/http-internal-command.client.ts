import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  InternalCommandClient,
  InternalCommandRequest,
  InternalCommandResult,
} from './internal-command.client';

export const INTERNAL_COMMAND_SECRET_HEADER = 'x-internal-secret';

@Injectable()
export class HttpInternalCommandClient implements InternalCommandClient {
  constructor(private readonly config: ConfigService) {}

  async applyBillerResult(
    request: InternalCommandRequest,
  ): Promise<InternalCommandResult> {
    const baseUrl = (
      this.config.get<string>('INTERNAL_COMMAND_BASE_URL') ??
      'http://localhost:3000'
    ).replace(/\/+$/, '');
    const secret = this.config.get<string>('INTERNAL_COMMAND_SECRET');
    if (!secret) {
      throw new Error('INTERNAL_COMMAND_SECRET is not configured');
    }

    const url = `${baseUrl}/internal/payments/${encodeURIComponent(request.reference)}/biller-result`;
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        [INTERNAL_COMMAND_SECRET_HEADER]: secret,
      },
      body: JSON.stringify({
        outcome: request.outcome,
        reason: request.reason,
      }),
    });
    if (!response.ok) {
      throw new Error(
        `Internal reconciliation command failed for ${request.reference}: HTTP ${response.status}`,
      );
    }
    return (await response.json()) as InternalCommandResult;
  }
}
