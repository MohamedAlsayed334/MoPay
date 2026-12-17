import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditModule } from '../platform/audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { AdminFeeRulesController } from './admin-fee-rules.controller';
import { FeeRulesAdminService } from './admin-fee-rules.service';
import { FeeRule } from './fee-rule.entity';
import { FeesService } from './fees.service';

@Module({
  imports: [
    AuditModule,
    AuthModule,
    TypeOrmModule.forFeature([FeeRule]),
  ],
  controllers: [AdminFeeRulesController],
  providers: [FeesService, FeeRulesAdminService],
  exports: [FeesService, FeeRulesAdminService],
})
export class FeesModule {}
