import {
  Body,
  Controller,
  Get,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard, AuthenticatedRequest } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { UserRole } from '../auth/user-role.enum';
import { AccountsWalletService } from './accounts-wallet.service';
import { TopUpDto } from './dto/top-up.dto';

@Controller('wallet')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.CUSTOMER, UserRole.AGENT)
export class WalletController {
  constructor(private readonly walletService: AccountsWalletService) {}

  /** US-3: my available/held balances (derived) and paginated history. */
  @Get()
  getWallet(
    @Req() request: AuthenticatedRequest,
    @Query('page') page?: string,
    @Query('size') size?: string,
  ) {
    return this.walletService.getWalletView(
      request.user!.sub,
      page === undefined ? 1 : Number(page),
      size === undefined ? 10 : Number(size),
    );
  }

  /** US-4 (simulated card): credit my wallet; returns the updated view. */
  @Post('top-up')
  async topUp(@Req() request: AuthenticatedRequest, @Body() dto: TopUpDto) {
    const ownerUserId = request.user!.sub;
    const { transactionId } = await this.walletService.topUpCard({
      ownerUserId,
      actorUserId: ownerUserId,
      amount: String(dto?.amount ?? ''),
    });
    const view = await this.walletService.getWalletView(ownerUserId, 1, 10);
    return { ...view, transactionId };
  }
}
