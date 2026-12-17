import { Controller, Get, Param, UseGuards } from '@nestjs/common';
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

  /** US-25: read-only audit log view. */
  @Get('audit-logs')
  listAuditLogs() {
    return this.support.listAuditLogs();
  }
}
