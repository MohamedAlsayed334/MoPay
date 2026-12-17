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

  list(): Promise<AuditLog[]> {
    return this.auditLogs.find({
      order: { createdAt: 'DESC', id: 'DESC' },
    });
  }
}
