import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { FeeRule } from './fee-rule.entity';
import { FeesService } from './fees.service';

@Module({
  imports: [TypeOrmModule.forFeature([FeeRule])],
  providers: [FeesService],
  exports: [FeesService],
})
export class FeesModule {}
