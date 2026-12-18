import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthenticatedRequest } from '../auth/jwt-auth.guard';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { UserRole } from '../auth/user-role.enum';
import { SupportService } from './support.service';

@Controller('support')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPPORT, UserRole.ADMIN)
export class SupportController {
  constructor(private readonly support: SupportService) {}

  /** US-20: payment lookup by reference with full history. */
  @Get('payments/:reference')
  searchPayment(@Param('reference') reference: string) {
    return this.support.searchPayment(reference);
  }

  /** US-27/D-9: support approval posts compensating refund ledger entries. */
  @Post('refunds/:refundId/approve')
  @HttpCode(200)
  approveRefund(
    @Req() request: AuthenticatedRequest,
    @Param('refundId') refundId: string,
  ) {
    return this.support.approveRefund(refundId, request.user!.sub);
  }

  /** US-27: support rejection; the refund ends REJECTED with no money moved. */
  @Post('refunds/:refundId/reject')
  @HttpCode(200)
  rejectRefund(
    @Req() request: AuthenticatedRequest,
    @Param('refundId') refundId: string,
    @Body() body: { reason?: string },
  ) {
    return this.support.rejectRefund(
      refundId,
      request.user!.sub,
      body?.reason,
    );
  }

  /** US-25: paged read-only audit log view. */
  @Get('audit-logs')
  listAuditLogs(@Query('page') page?: string, @Query('size') size?: string) {
    return this.support.listAuditLogs(
      page === undefined ? 1 : Number(page),
      size === undefined ? 10 : Number(size),
    );
  }
}
