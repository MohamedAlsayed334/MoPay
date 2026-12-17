import {
  Body,
  Controller,
  Param,
  Patch,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthenticatedRequest, JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { UserRole } from '../auth/user-role.enum';
import { FeeRulesAdminService } from './admin-fee-rules.service';
import { UpdateFeeRuleDto } from './dto/update-fee-rule.dto';

/** US-24: admin edits fee rules without redeploy. */
@Controller('admin/fee-rules')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
export class AdminFeeRulesController {
  constructor(private readonly feeRules: FeeRulesAdminService) {}

  @Patch(':ruleId')
  updateFeeRule(
    @Req() request: AuthenticatedRequest,
    @Param('ruleId') ruleId: string,
    @Body() dto: UpdateFeeRuleDto,
  ) {
    return this.feeRules.updateRule(
      ruleId,
      {
        fixedFee: dto?.fixedFee,
        percent: dto?.percent,
        minFee: dto?.minFee,
        tierThreshold: dto?.tierThreshold,
        tierFeeBelow: dto?.tierFeeBelow,
        tierFeeAbove: dto?.tierFeeAbove,
        promotionStart: dto?.promotionStart,
        promotionEnd: dto?.promotionEnd,
        active: dto?.active,
      },
      request.user?.sub ?? null,
    );
  }
}
