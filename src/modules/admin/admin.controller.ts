import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthenticatedRequest, JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { UserRole } from '../auth/user-role.enum';
import { AdminService } from './admin.service';
import { UpdateConfigDto } from './dto/update-config.dto';

@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN, UserRole.SUPPORT)
export class AdminController {
  constructor(private readonly admin: AdminService) {}

  @Get('ping')
  ping() {
    return { ok: true };
  }

  @Patch('config/:key')
  @Roles(UserRole.ADMIN)
  updateConfig(
    @Req() request: AuthenticatedRequest,
    @Param('key') key: string,
    @Body() dto: UpdateConfigDto,
  ) {
    return this.admin.updateConfig(key, dto?.value, request.user?.sub ?? null);
  }

  @Post('users/:userId/verify')
  @HttpCode(200)
  @Roles(UserRole.ADMIN)
  verifyUser(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
  ) {
    return this.admin.verifyUser(userId, request.user?.sub ?? null);
  }

  @Get('reports/daily-totals')
  @Roles(UserRole.ADMIN)
  dailyTotals(@Query('date') date: string) {
    return this.admin.getDailyTotals(date);
  }
}
