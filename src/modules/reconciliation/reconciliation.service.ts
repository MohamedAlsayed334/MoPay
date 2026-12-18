import { BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import {
  SETTLEMENT_PORT,
  SettlementPort,
  SettlementRecord,
} from '../biller-integration/settlement.port';
import { moneyToCents } from '../platform/money/money';
import {
  INTERNAL_COMMAND_CLIENT,
  InternalCommandClient,
} from './internal-command.client';
import {
  ReconciliationItem,
  ReconciliationItemResult,
} from './reconciliation-item.entity';
import { ReconciliationPaymentView } from './reconciliation-payment-view.entity';
import { SettlementFile } from './settlement-file.entity';

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
// Worker modules never import the payment-processing module (ADR-0003);
// projection states are plain values carried by enriched events.
const PAYLINK_STATE_COMPLETED = 'Completed';
const PAYLINK_STATE_UNKNOWN = 'Unknown';

export interface ReconciliationReportItem {
  paymentReference: string;
  billerReference: string;
  billerAmount: string | null;
  paylinkState: string | null;
  result: ReconciliationItemResult;
  detail: string | null;
}

export interface ReconciliationReport {
  date: string;
  billerCode: string;
  settlementFileId: string;
  rowCount: number;
  matched: number;
  mismatched: number;
  resolved: number;
  items: ReconciliationReportItem[];
}

interface PlannedItem extends ReconciliationReportItem {
  resolve?: { reference: string; outcome: 'CONFIRMED' | 'REFUSED'; reason: string };
}

function sameAmount(left: string, right: string): boolean {
  try {
    return moneyToCents(left) === moneyToCents(right);
  } catch {
    return false;
  }
}

/**
 * US-26/HC7/D-12 nightly reconciliation (ADR-0002/ADR-0003):
 * - fetches normalised settlement records through Biller Integration's
 *   fetchSettlement(date) port (never parses raw CSV here);
 * - compares them with the event-fed reconciliation_payment_view;
 * - records MATCHED / MISMATCH items and the settlement file row;
 * - resolves Unknown payments only via the internal monolith command to
 *   ApplyBillerResult, never by writing payment/ledger tables.
 */
@Injectable()
export class ReconciliationService {
  private readonly logger = new Logger(ReconciliationService.name);

  constructor(
    @InjectRepository(SettlementFile)
    private readonly settlementFiles: Repository<SettlementFile>,
    @InjectRepository(ReconciliationItem)
    private readonly items: Repository<ReconciliationItem>,
    @InjectRepository(ReconciliationPaymentView)
    private readonly views: Repository<ReconciliationPaymentView>,
    @Inject(SETTLEMENT_PORT)
    private readonly settlement: SettlementPort,
    @Inject(INTERNAL_COMMAND_CLIENT)
    private readonly internalCommand: InternalCommandClient,
  ) {}

  async runReconciliation(
    date: string,
    billerCode = 'ELECTROCO',
  ): Promise<ReconciliationReport> {
    if (!DATE_PATTERN.test(String(date ?? '').trim())) {
      throw new BadRequestException('date must be YYYY-MM-DD');
    }
    const code = String(billerCode ?? '').trim().toUpperCase() || 'ELECTROCO';

    const records = await this.settlement.fetchSettlement(date, code);
    const settlementFile = await this.saveSettlementFile(code, date, records);
    const views = await this.views.find();
    const viewsByReference = new Map(
      views.map((view) => [view.paymentReference, view]),
    );
    const recordsByReference = new Map(
      records.map((record) => [record.reference, record]),
    );

    const planned: PlannedItem[] = [];
    let resolved = 0;

    for (const record of records) {
      const view = viewsByReference.get(record.reference);
      if (!view) {
        planned.push({
          paymentReference: record.reference,
          billerReference: record.reference,
          billerAmount: record.amount,
          paylinkState: null,
          result: ReconciliationItemResult.MISMATCH,
          detail: 'settlement line has no matching PayLink payment',
        });
        continue;
      }

      if (view.state === PAYLINK_STATE_COMPLETED) {
        const matches = sameAmount(view.amount, record.amount);
        planned.push({
          paymentReference: record.reference,
          billerReference: record.reference,
          billerAmount: record.amount,
          paylinkState: view.state,
          result: matches
            ? ReconciliationItemResult.MATCHED
            : ReconciliationItemResult.MISMATCH,
          detail: matches ? null : 'amount differs from PayLink payment',
        });
        continue;
      }

      if (
        view.state === PAYLINK_STATE_UNKNOWN &&
        sameAmount(view.amount, record.amount)
      ) {
        planned.push({
          paymentReference: record.reference,
          billerReference: record.reference,
          billerAmount: record.amount,
          paylinkState: view.state,
          result: ReconciliationItemResult.MATCHED,
          detail: 'resolved Unknown via internal command: settlement confirms payment',
          resolve: {
            reference: record.reference,
            outcome: 'CONFIRMED',
            reason: 'settlement file lists payment',
          },
        });
        resolved += 1;
        continue;
      }

      // e.g. PayLink has the payment Failed (or Rejected) while the biller
      // settlement file lists it (US-26/HC7), or the amounts disagree.
      planned.push({
        paymentReference: record.reference,
        billerReference: record.reference,
        billerAmount: record.amount,
        paylinkState: view.state,
        result: ReconciliationItemResult.MISMATCH,
        detail: 'settlement file lists a payment PayLink did not complete',
      });
    }

    for (const view of views) {
      if (recordsByReference.has(view.paymentReference)) continue;
      if (view.state !== PAYLINK_STATE_UNKNOWN) continue;
      planned.push({
        paymentReference: view.paymentReference,
        billerReference: view.paymentReference,
        billerAmount: null,
        paylinkState: view.state,
        result: ReconciliationItemResult.MISMATCH,
        detail: 'absent from settlement file; resolved Unknown -> Failed -> Refunded',
        resolve: {
          reference: view.paymentReference,
          outcome: 'REFUSED',
          reason: 'payment not listed in settlement file',
        },
      });
      resolved += 1;
    }

    for (const item of planned) {
      if (!item.resolve) continue;
      const result = await this.internalCommand.applyBillerResult({
        reference: item.resolve.reference,
        outcome: item.resolve.outcome,
        reason: item.resolve.reason,
      });
      this.logger.log(
        `Reconciliation resolved ${item.resolve.reference} with ${item.resolve.outcome}: applied=${String(result.applied)} state=${result.state}`,
      );
    }

    const persisted = await this.replaceItems(settlementFile.id, planned);
    const matched = persisted.filter(
      (item) => item.result === ReconciliationItemResult.MATCHED,
    ).length;
    const mismatched = persisted.filter(
      (item) => item.result === ReconciliationItemResult.MISMATCH,
    ).length;

    return {
      date,
      billerCode: code,
      settlementFileId: settlementFile.id,
      rowCount: records.length,
      matched,
      mismatched,
      resolved,
      items: persisted.map((item) => ({
        paymentReference: item.paymentReference,
        billerReference: item.billerReference,
        billerAmount: item.billerAmount,
        paylinkState: item.paylinkState,
        result: item.result,
        detail: item.detail,
      })),
    };
  }

  private async saveSettlementFile(
    billerCode: string,
    businessDate: string,
    records: SettlementRecord[],
  ): Promise<SettlementFile> {
    const existing = await this.settlementFiles.findOne({
      where: { billerCode, businessDate },
    });
    const fileName = `${billerCode.toLowerCase()}-settlement-${businessDate}.csv`;
    if (existing) {
      existing.fileName = fileName;
      existing.rowCount = records.length;
      existing.uploadedAt = new Date();
      return this.settlementFiles.save(existing);
    }
    return this.settlementFiles.save(
      this.settlementFiles.create({
        billerCode,
        businessDate,
        fileName,
        rowCount: records.length,
      }),
    );
  }

  private async replaceItems(
    settlementFileId: string,
    planned: PlannedItem[],
  ): Promise<ReconciliationItem[]> {
    await this.items.delete({ settlementFileId });
    if (planned.length === 0) return [];
    const saved = await this.items.save(
      planned.map((item) =>
        this.items.create({
          settlementFileId,
          paymentReference: item.paymentReference,
          billerReference: item.billerReference,
          billerAmount: item.billerAmount,
          paylinkState: item.paylinkState,
          result: item.result,
          detail: item.detail,
        }),
      ),
    );
    return saved;
  }
}
