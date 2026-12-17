import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditLog } from './audit-log.entity';
import { AUDIT_PORT } from './audit.port';
import { TypeOrmAuditPort } from './typeorm-audit.port';

@Global()
@Module({
  imports: [TypeOrmModule.forFeature([AuditLog])],
  providers: [{ provide: AUDIT_PORT, useClass: TypeOrmAuditPort }],
  exports: [AUDIT_PORT],
})
export class AuditModule {}
