import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { BillerCatalogService } from '../biller-catalog/biller-catalog.service';
import { BillerGatewayFactory } from '../biller-integration/biller-gateway.factory';
import { FeesService } from '../fees/fees.service';
import {
  assertPositiveMoney,
  centsToMoney,
  moneyToCents,
} from '../platform/money/money';
import { Inquiry } from './inquiry.entity';

export interface CreateInquiryParams {
  billerServiceId?: string;
  accountRef?: string;
  meterNumber?: string;
}

export interface InquiryView {
  id: string;
  billerServiceId: string;
  accountRef: string;
  amount: string;
  fee: string;
  total: string;
  billerReference: string;
  expiresAt: Date;
  createdAt: Date;
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_EXPIRY_SECONDS = 600;

@Injectable()
export class InquiryService {
  constructor(
    @InjectRepository(Inquiry)
    private readonly inquiries: Repository<Inquiry>,
    private readonly catalog: BillerCatalogService,
    private readonly fees: FeesService,
    private readonly gateways: BillerGatewayFactory,
    private readonly config: ConfigService,
  ) {}

  /**
   * US-8/D-6: asks the biller what is due, calculates the fee, and stores
   * the amount/fee/total snapshot with a 10-minute (configurable) expiry.
   * BILL_NOT_FOUND and BILLER_UNAVAILABLE bubble up and store nothing.
   */
  async inquire(
    requesterUserId: string,
    params: CreateInquiryParams,
  ): Promise<InquiryView> {
    const billerServiceId = String(params?.billerServiceId ?? '').trim();
    if (!UUID_PATTERN.test(billerServiceId)) {
      throw new BadRequestException('billerServiceId must be a UUID');
    }
    const accountRef = String(
      params?.accountRef ?? params?.meterNumber ?? '',
    ).trim();
    if (!accountRef || accountRef.length > 255) {
      throw new BadRequestException(
        'accountRef is required and must be at most 255 characters',
      );
    }

    await this.catalog.assertActiveForNewWork(billerServiceId);
    const { service, biller } =
      await this.catalog.getServiceContext(billerServiceId);
    const gateway = this.gateways.forBiller(biller.code);
    const bill = await gateway.inquire({ accountRef });
    const amount = assertPositiveMoney(bill.amount);
    const fee = await this.fees.calculateFee({
      category: service.category,
      billerServiceId: service.id,
      amount,
    });
    const total = centsToMoney(moneyToCents(amount) + moneyToCents(fee));
    const expiresAt = new Date(Date.now() + this.expirySeconds() * 1000);

    const saved = await this.inquiries.save(
      this.inquiries.create({
        requesterUserId,
        billerServiceId,
        accountRef,
        amount,
        fee,
        total,
        billerReference: bill.billerReference,
        expiresAt,
        paymentId: null,
      }),
    );
    return this.toView(saved);
  }

  async getForRequester(id: string, requesterUserId: string): Promise<Inquiry> {
    const inquiry = await this.inquiries.findOne({ where: { id } });
    if (!inquiry || inquiry.requesterUserId !== requesterUserId) {
      throw new NotFoundException('Inquiry not found');
    }
    return inquiry;
  }

  private expirySeconds(): number {
    const raw = Number(this.config.get<string>('INQUIRY_TTL_SECONDS'));
    return Number.isFinite(raw) && raw > 0
      ? Math.trunc(raw)
      : DEFAULT_EXPIRY_SECONDS;
  }

  private toView(inquiry: Inquiry): InquiryView {
    return {
      id: inquiry.id,
      billerServiceId: inquiry.billerServiceId,
      accountRef: inquiry.accountRef,
      amount: inquiry.amount,
      fee: inquiry.fee,
      total: inquiry.total,
      billerReference: inquiry.billerReference,
      expiresAt: inquiry.expiresAt,
      createdAt: inquiry.createdAt,
    };
  }
}
