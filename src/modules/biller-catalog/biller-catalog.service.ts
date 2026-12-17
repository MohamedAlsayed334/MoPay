import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { AUDIT_PORT, AuditPort } from '../platform/audit/audit.port';
import { Biller } from './biller.entity';
import { BillerService, RequiredField } from './biller-service.entity';

/**
 * Thrown when new inquiry/payment work targets a disabled biller or
 * service (US-6). Carries `code: 'BILLER_DISABLED'` so later tickets
 * (inquiry/payment commands) can map it to their rejection reason.
 * In-flight payments are unaffected: they never re-check this.
 */
export class BillerDisabledError extends Error {
  readonly code = 'BILLER_DISABLED';

  constructor(message = 'Biller is disabled') {
    super(message);
    this.name = 'BillerDisabledError';
  }
}

export interface CreateBillerInput {
  name?: string;
  code?: string;
}

export interface CreateBillerServiceInput {
  name?: string;
  code?: string;
  category?: string;
  requiredFields?: Array<RequiredField | string>;
  minAmount?: string | null;
  maxAmount?: string | null;
}

export interface UpdateBillerInput {
  name?: string;
  code?: string;
  isActive?: boolean;
}

export interface CatalogServiceView {
  id: string;
  billerId: string;
  name: string;
  code: string;
  category: string;
  requiredFields: RequiredField[];
  minAmount: string | null;
  maxAmount: string | null;
  isActive: boolean;
}

export interface CatalogBillerView {
  id: string;
  name: string;
  code: string;
  isActive: boolean;
  services: CatalogServiceView[];
}

/**
 * Sole writer of `billers`/`biller_services` (ADR-0003, phase2-spec
 * §3). No class-validator in this repo: inputs are validated here.
 */
@Injectable()
export class BillerCatalogService {
  constructor(
    private readonly dataSource: DataSource,
    @InjectRepository(Biller)
    private readonly billers: Repository<Biller>,
    @InjectRepository(BillerService)
    private readonly services: Repository<BillerService>,
    @Inject(AUDIT_PORT)
    private readonly audit: AuditPort,
  ) {}

  async createBiller(input: CreateBillerInput): Promise<Biller> {
    const name = requireText(input?.name, 'name');
    const code = requireText(input?.code, 'code');
    try {
      return await this.billers.save(
        this.billers.create({ name, code, isActive: true }),
      );
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException('Biller code already exists');
      }
      throw err;
    }
  }

  async createService(
    billerId: string,
    input: CreateBillerServiceInput,
  ): Promise<BillerService> {
    const biller = await this.billers.findOneBy({ id: billerId });
    if (!biller) {
      throw new NotFoundException('Biller not found');
    }
    const name = requireText(input?.name, 'name');
    const code = requireText(input?.code, 'code');
    const category = requireText(input?.category, 'category');
    const requiredFields = normalizeRequiredFields(input?.requiredFields);
    const minAmount = normalizeAmount(input?.minAmount, 'minAmount');
    const maxAmount = normalizeAmount(input?.maxAmount, 'maxAmount');
    if (
      minAmount !== null &&
      maxAmount !== null &&
      Number(minAmount) > Number(maxAmount)
    ) {
      throw new BadRequestException('minAmount must not exceed maxAmount');
    }
    return this.services.save(
      this.services.create({
        billerId: biller.id,
        name,
        code,
        category,
        requiredFields,
        minAmount,
        maxAmount,
        isActive: true,
      }),
    );
  }

  async updateBiller(
    id: string,
    input: UpdateBillerInput,
  ): Promise<Biller> {
    const biller = await this.billers.findOneBy({ id });
    if (!biller) {
      throw new NotFoundException('Biller not found');
    }
    if (input?.name !== undefined) {
      biller.name = requireText(input.name, 'name');
    }
    if (input?.code !== undefined) {
      biller.code = requireText(input.code, 'code');
    }
    if (input?.isActive !== undefined) {
      if (typeof input.isActive !== 'boolean') {
        throw new BadRequestException('isActive must be a boolean');
      }
      biller.isActive = input.isActive;
    }
    try {
      return await this.billers.save(biller);
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException('Biller code already exists');
      }
      throw err;
    }
  }

  /** US-6: disables the biller; the audit row commits in the same tx. */
  async disableBiller(
    id: string,
    actorUserId?: string | null,
  ): Promise<Biller> {
    return this.dataSource.transaction(async (manager) => {
      const repo = manager.getRepository(Biller);
      const biller = await repo.findOneBy({ id });
      if (!biller) {
        throw new NotFoundException('Biller not found');
      }
      biller.isActive = false;
      const saved = await repo.save(biller);
      await this.audit.record(manager, {
        actorUserId: actorUserId ?? null,
        action: 'BILLER_DISABLED',
        entityType: 'Biller',
        entityId: biller.id,
        reason: 'admin disabled biller (US-6)',
        details: { code: biller.code },
      });
      return saved;
    });
  }

  async getBillerService(id: string): Promise<BillerService> {
    const service = await this.services.findOneBy({ id });
    if (!service) {
      throw new NotFoundException('Biller service not found');
    }
    return service;
  }

  /**
   * Port for later inquiry/payment tickets to reject NEW work for a
   * disabled biller/service with BILLER_DISABLED (US-6). Returns
   * nothing on success; in-flight payments never call this.
   */
  async assertActiveForNewWork(billerServiceId: string): Promise<void> {
    const service = await this.getBillerService(billerServiceId);
    const biller = await this.billers.findOneBy({ id: service.billerId });
    if (!service.isActive || !biller?.isActive) {
      throw new BillerDisabledError();
    }
  }

  /** US-7: active billers with their active services only. */
  async listActiveCatalog(): Promise<CatalogBillerView[]> {
    const billers = await this.billers.find({
      where: { isActive: true },
      relations: { services: true },
      order: { name: 'ASC', services: { name: 'ASC' } },
    });
    return billers.map((biller) => ({
      id: biller.id,
      name: biller.name,
      code: biller.code,
      isActive: biller.isActive,
      services: (biller.services ?? [])
        .filter((service) => service.isActive)
        .map((service) => ({
          id: service.id,
          billerId: service.billerId,
          name: service.name,
          code: service.code,
          category: service.category,
          requiredFields: service.requiredFields ?? [],
          minAmount: service.minAmount,
          maxAmount: service.maxAmount,
          isActive: service.isActive,
        })),
    }));
  }
}

function requireText(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new BadRequestException(`${field} is required`);
  }
  return value.trim();
}

/**
 * Accepts `{name,label}` objects or plain field-name strings.
 * Choice: plain strings normalize to `{ name, label: name }` so the
 * stored/displayed shape is always uniform objects.
 */
function normalizeRequiredFields(
  input: Array<RequiredField | string> | undefined,
): RequiredField[] {
  if (input === undefined || input === null) {
    return [];
  }
  if (!Array.isArray(input)) {
    throw new BadRequestException('requiredFields must be an array');
  }
  return input.map((field) => {
    if (typeof field === 'string') {
      const name = requireText(field, 'requiredFields entry');
      return { name, label: name };
    }
    if (field && typeof field === 'object') {
      const name = requireText(field.name, 'requiredFields entry name');
      const label =
        typeof field.label === 'string' && field.label.trim().length > 0
          ? field.label.trim()
          : name;
      return { name, label };
    }
    throw new BadRequestException('requiredFields entries are invalid');
  });
}

function normalizeAmount(
  value: string | null | undefined,
  field: string,
): string | null {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  const text = String(value).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(text) || Number(text) < 0) {
    throw new BadRequestException(`${field} must be a non-negative amount`);
  }
  return text;
}

function isUniqueViolation(err: unknown): boolean {
  const code = (err as { code?: string })?.code;
  if (code === '23505') return true;
  const driverError = (err as { driverError?: { code?: string } })
    ?.driverError;
  if (driverError?.code === '23505') return true;
  return /duplicate key|unique/i.test(String((err as Error)?.message ?? err));
}
