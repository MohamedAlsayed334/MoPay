import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AuthenticatedRequest, JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { UserRole } from '../auth/user-role.enum';
import { isUuid } from '../platform/validation/uuid';
import { BlockAccountDto } from './dto/block-account.dto';
import { FraudService } from './fraud.service';

/** US-21: support blocks and unblocks customer accounts. */
@Controller('support/accounts')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.SUPPORT, UserRole.ADMIN)
export class FraudController {
  constructor(private readonly fraud: FraudService) {}

  @Post(':userId/block')
  @HttpCode(200)
  blockAccount(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
    @Body() dto: BlockAccountDto,
  ) {
    this.assertUserId(userId);
    return this.fraud.blockAccount({
      userId,
      actorUserId: request.user!.sub,
      reason: dto?.reason,
    });
  }

  @Post(':userId/unblock')
  @HttpCode(200)
  unblockAccount(
    @Req() request: AuthenticatedRequest,
    @Param('userId') userId: string,
  ) {
    this.assertUserId(userId);
    return this.fraud.unblockAccount(userId, request.user!.sub);
  }

  private assertUserId(userId: string): void {
    if (!isUuid(userId)) {
      throw new BadRequestException('userId must be a UUID');
    }
  }
}
