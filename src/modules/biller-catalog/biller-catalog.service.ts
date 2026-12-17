import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { AUDIT_PORT, AuditPort } from '../platform/audit/audit.port';
import { moneyToCents, normalizeMoney } from '../platform/money/money';
import { Biller } from './biller.entity';
import { BillerService, RequiredField } from './biller-service.entity';

/**
 * Thrown when new inquiry/payment work targets a disabled biller or
 * service (US-6). It is a 400 with `code: 'BILLER_DISABLED'` so callers
 * reject new work with that reason instead of a 500. In-flight payments
 * are unaffected: they never re-check this.
 */
export class BillerDisabledError extends BadRequestException {
  readonly code = 'BILLER_DISABLED';

  constructor(message = 'Biller is disabled') {
    super({ code: 'BILLER_DISABLED', message });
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

export interface UpdateBillerServiceInput {
  name?: string;
  code?: string;
  category?: string;
  requiredFields?: Array<RequiredField | string>;
  minAmount?: string | null;
  maxAmount?: string | null;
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

  async createBiller(
    input: CreateBillerInput,
    actorUserId?: string | null,
  ): Promise<Biller> {
    const name = requireText(input?.name, 'name');
    const code = requireText(input?.code, 'code');
    try {
      return await this.dataSource.transaction(async (manager) => {
        const repo = manager.getRepository(Biller);
        const saved = await repo.save(
          repo.create({ name, code, isActive: true }),
        );
        await this.audit.record(manager, {
          actorUserId: actorUserId ?? null,
          action: 'BILLER_CREATED',
          entityType: 'Biller',
          entityId: saved.id,
          reason: 'admin created biller (US-6)',
          details: { code: saved.code },
        });
        return saved;
      });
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
    actorUserId?: string | null,
  ): Promise<BillerService> {
    const name = requireText(input?.name, 'name');
    const code = requireText(input?.code, 'code');
    const category = requireText(input?.category, 'category');
    const requiredFields = normalizeRequiredFields(input?.requiredFields);
    const minAmount = normalizeAmount(input?.minAmount, 'minAmount');
    const maxAmount = normalizeAmount(input?.maxAmount, 'maxAmount');
    assertAmountRange(minAmount, maxAmount);
    return this.dataSource.transaction(async (manager) => {
      const billersRepo = manager.getRepository(Biller);
      const biller = await billersRepo.findOneBy({ id: billerId });
      if (!biller) {
        throw new NotFoundException('Biller not found');
      }
      const repo = manager.getRepository(BillerService);
      const saved = await repo.save(
        repo.create({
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
      await this.audit.record(manager, {
        actorUserId: actorUserId ?? null,
        action: 'BILLER_SERVICE_CREATED',
        entityType: 'BillerService',
        entityId: saved.id,
        reason: 'admin added biller service (US-6)',
        details: { billerId: biller.id, code: saved.code, category: saved.category },
      });
      return saved;
    });
  }

  async updateBiller(
    id: string,
    input: UpdateBillerInput,
    actorUserId?: string | null,
  ): Promise<Biller> {
    if (input?.isActive !== undefined && typeof input.isActive !== 'boolean') {
      throw new BadRequestException('isActive must be a boolean');
    }
    try {
      return await this.dataSource.transaction(async (manager) => {
        const repo = manager.getRepository(Biller);
        const biller = await repo.findOneBy({ id });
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
          biller.isActive = input.isActive;
        }
        const saved = await repo.save(biller);
        const disabled = input?.isActive === false;
        await this.audit.record(manager, {
          actorUserId: actorUserId ?? null,
          action: disabled ? 'BILLER_DISABLED' : 'BILLER_UPDATED',
          entityType: 'Biller',
          entityId: saved.id,
          reason: disabled
            ? 'admin disabled biller (US-6)'
            : 'admin edited biller (US-6)',
          details: { code: saved.code, isActive: saved.isActive },
        });
        return saved;
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        throw new ConflictException('Biller code already exists');
      }
      throw err;
    }
  }

  /** US-6: edits a service that belongs to the given biller. */
  async updateService(
    billerId: string,
    serviceId: string,
    input: UpdateBillerServiceInput,
    actorUserId?: string | null,
  ): Promise<BillerService> {
    return this.dataSource.transaction(async (manager) => {
      const service = await findServiceInBiller(manager, billerId, serviceId);
      if (input?.name !== undefined) {
        service.name = requireText(input.name, 'name');
      }
      if (input?.code !== undefined) {
        service.code = requireText(input.code, 'code');
      }
      if (input?.category !== undefined) {
        service.category = requireText(input.category, 'category');
      }
      if (input?.requiredFields !== undefined) {
        service.requiredFields = normalizeRequiredFields(input.requiredFields);
      }
      if (input?.minAmount !== undefined) {
        service.minAmount = normalizeAmount(input.minAmount, 'minAmount');
      }
      if (input?.maxAmount !== undefined) {
        service.maxAmount = normalizeAmount(input.maxAmount, 'maxAmount');
      }
      assertAmountRange(service.minAmount, service.maxAmount);
      const saved = await manager.getRepository(BillerService).save(service);
      await this.audit.record(manager, {
        actorUserId: actorUserId ?? null,
        action: 'BILLER_SERVICE_UPDATED',
        entityType: 'BillerService',
        entityId: saved.id,
        reason: 'admin edited biller service (US-6)',
        details: {
          billerId: saved.billerId,
          code: saved.code,
          category: saved.category,
        },
      });
      return saved;
    });
  }

  /** US-6: disables one service; the audit row commits in the same tx. */
  async disableService(
    billerId: string,
    serviceId: string,
    actorUserId?: string | null,
  ): Promise<BillerService> {
    return this.dataSource.transaction(async (manager) => {
      const service = await findServiceInBiller(manager, billerId, serviceId);
      service.isActive = false;
      const saved = await manager.getRepository(BillerService).save(service);
      await this.audit.record(manager, {
        actorUserId: actorUserId ?? null,
        action: 'BILLER_SERVICE_DISABLED',
        entityType: 'BillerService',
        entityId: saved.id,
        reason: 'admin disabled biller service (US-6)',
        details: { billerId: saved.billerId, code: saved.code },
      });
      return saved;
    });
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

  /** Port for inquiry/pay: the service and its biller (for biller code). */
  async getServiceAndBiller(
    billerServiceId: string,
  ): Promise<{ service: BillerService; biller: Biller }> {
    const service = await this.getBillerService(billerServiceId);
    const biller = await this.billers.findOneBy({ id: service.billerId });
    if (!biller) {
      throw new NotFoundException('Biller not found');
    }
    return { service, biller };
  }

  /**
   * Port for later inquiry/payment tickets to reject NEW work for a
   * disabled biller/service with BILLER_DISABLED (US-6). Returns
   * nothing on success; in-flight payments never call this.
   */
  async assertActiveForNewWork(billerServiceId: string): Promise<void> {
    await this.getActiveServiceAndBiller(billerServiceId);
  }

  /** One lookup that returns the service and biller, or rejects if disabled. */
  async getActiveServiceAndBiller(
    billerServiceId: string,
  ): Promise<{ service: BillerService; biller: Biller }> {
    const context = await this.getServiceAndBiller(billerServiceId);
    if (!context.service.isActive || !context.biller.isActive) {
      throw new BillerDisabledError();
    }
    return context;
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

async function findServiceInBiller(
  manager: EntityManager,
  billerId: string,
  serviceId: string,
): Promise<BillerService> {
  const biller = await manager.getRepository(Biller).findOneBy({ id: billerId });
  if (!biller) {
    throw new NotFoundException('Biller not found');
  }
  const service = await manager
    .getRepository(BillerService)
    .findOneBy({ id: serviceId, billerId });
  if (!service) {
    throw new NotFoundException('Biller service not found');
  }
  return service;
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
  if (!/^\d+(\.\d{1,2})?$/.test(text)) {
    throw new BadRequestException(`${field} must be a non-negative amount`);
  }
  return normalizeMoney(text);
}

function assertAmountRange(
  minAmount: string | null,
  maxAmount: string | null,
): void {
  if (
    minAmount !== null &&
    maxAmount !== null &&
    moneyToCents(minAmount) > moneyToCents(maxAmount)
  ) {
    throw new BadRequestException('minAmount must not exceed maxAmount');
  }
}

function isUniqueViolation(err: unknown): boolean {
  const code = (err as { code?: string })?.code;
  if (code === '23505') return true;
  const driverError = (err as { driverError?: { code?: string } })
    ?.driverError;
  return driverError?.code === '23505';
}
