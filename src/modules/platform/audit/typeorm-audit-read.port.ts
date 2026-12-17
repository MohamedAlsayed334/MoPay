import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AuditLog } from './audit-log.entity';
import { AuditReadPort } from './audit-read.port';

@Injectable()
export class TypeOrmAuditReadPort implements AuditReadPort {
  constructor(
    @InjectRepository(AuditLog)
    private readonly auditLogs: Repository<AuditLog>,
  ) {}

  async list(
    page: number,
    size: number,
  ): Promise<{ items: AuditLog[]; total: number }> {
    const [items, total] = await this.auditLogs.findAndCount({
      order: { createdAt: 'DESC', id: 'DESC' },
      skip: (page - 1) * size,
      take: size,
    });
    return { items, total };
  }
}
