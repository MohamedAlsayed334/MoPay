import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditLog } from './audit-log.entity';
import { AUDIT_READ_PORT } from './audit-read.port';
import { AUDIT_PORT } from './audit.port';
import { TypeOrmAuditPort } from './typeorm-audit.port';
import { TypeOrmAuditReadPort } from './typeorm-audit-read.port';

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([AuditLog])],
  providers: [
    { provide: AUDIT_PORT, useClass: TypeOrmAuditPort },
    { provide: AUDIT_READ_PORT, useClass: TypeOrmAuditReadPort },
  ],
  exports: [AUDIT_PORT, AUDIT_READ_PORT],
})
export class AuditModule {}
