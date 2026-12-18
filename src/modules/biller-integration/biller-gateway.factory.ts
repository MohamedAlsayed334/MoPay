import { BadRequestException } from '@nestjs/common';
import { BillerGateway } from './biller-gateway';
import { AquaCoAdapter } from './aquaco/aquaco.adapter';
import { ElectroCoV1Adapter } from './electroco/electroco-v1.adapter';
import { ElectroCoV2Adapter } from './electroco/electroco-v2.adapter';
import { TopUpNetAdapter } from './topupnet/topupnet.adapter';

export interface BillerGatewayFactoryOptions {
  electrocoBaseUrl: string;
  aquacoBaseUrl: string;
  electrocoTimeoutMs?: number;
  aquacoTimeoutMs?: number;
  electrocoApiVersion?: string;
  electrocoHmacSecret?: string;
  topupnetBaseUrl?: string;
  topupnetTimeoutMs?: number;
  topupnetCallbackUrl?: string;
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
      if (version === 'v2') {
        return new ElectroCoV2Adapter({
          baseUrl: this.options.electrocoBaseUrl,
          timeoutMs: this.options.electrocoTimeoutMs,
          hmacSecret: this.options.electrocoHmacSecret,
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
    if (code === 'TOPUPNET') {
      return new TopUpNetAdapter({
        baseUrl: this.options.topupnetBaseUrl ?? this.options.electrocoBaseUrl,
        timeoutMs: this.options.topupnetTimeoutMs ?? this.options.electrocoTimeoutMs,
        callbackUrl:
          this.options.topupnetCallbackUrl ??
          'http://localhost:3000/callbacks/topupnet',
      });
    }
    throw new BadRequestException(`Unsupported biller code: ${billerCode}`);
  }
}
