import { BadRequestException } from '@nestjs/common';
import { BillerGateway } from './biller-gateway';
import { AquaCoAdapter } from './aquaco/aquaco.adapter';
import { ElectroCoV1Adapter } from './electroco/electroco-v1.adapter';

export interface BillerGatewayFactoryOptions {
  electrocoBaseUrl: string;
  aquacoBaseUrl: string;
  electrocoTimeoutMs?: number;
  aquacoTimeoutMs?: number;
  electrocoApiVersion?: string;
}

/**
 * Factory pattern: picks the adapter for a biller code and the configured
 * ElectroCo API version, so callers never construct adapters themselves
 * and a v2 change stays inside the ElectroCo integration.
 */
export class BillerGatewayFactory {
  private readonly options: BillerGatewayFactoryOptions;

  constructor(options: BillerGatewayFactoryOptions) {
    this.options = options;
  }

  forBiller(billerCode: string): BillerGateway {
    const code = String(billerCode ?? '').trim().toUpperCase();
    if (code === 'ELECTROCO') {
      const version = String(this.options.electrocoApiVersion ?? 'v1').trim().toLowerCase();
      if (version === 'v1') {
        return new ElectroCoV1Adapter({
          baseUrl: this.options.electrocoBaseUrl,
          timeoutMs: this.options.electrocoTimeoutMs,
        });
      }
      throw new BadRequestException(
        `Unsupported ElectroCo API version: ${this.options.electrocoApiVersion}`,
      );
    }
    if (code === 'AQUACO') {
      return new AquaCoAdapter({
        baseUrl: this.options.aquacoBaseUrl,
        timeoutMs: this.options.aquacoTimeoutMs,
      });
    }
    throw new BadRequestException(`Unsupported biller code: ${billerCode}`);
  }
}
