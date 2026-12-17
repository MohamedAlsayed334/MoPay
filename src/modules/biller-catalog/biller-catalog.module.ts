import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditModule } from '../platform/audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { AdminBillersController } from './admin-billers.controller';
import { Biller } from './biller.entity';
import { BillerService } from './biller-service.entity';
import { BillerCatalogService } from './biller-catalog.service';
import { BillersController } from './billers.controller';

@Module({
  imports: [
    AuditModule,
    TypeOrmModule.forFeature([Biller, BillerService]),
    // Controllers need the JWT/role guards from AuthModule.
    AuthModule,
  ],
  controllers: [BillersController, AdminBillersController],
  providers: [BillerCatalogService],
  exports: [BillerCatalogService],
})
export class BillerCatalogModule {}
