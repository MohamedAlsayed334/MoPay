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
import { AgentCashTopUpDto } from './dto/agent-cash-top-up.dto';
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

  /**
   * US-4 (agent cash): an AGENT takes cash from a customer and tops
   * up the customer's wallet by phone; the agent's float is debited
   * in the same transaction.
   */
  @Post('top-up/agent-cash')
  @Roles(UserRole.AGENT)
  async topUpAgentCash(
    @Req() request: AuthenticatedRequest,
    @Body() dto: AgentCashTopUpDto,
  ) {
    const agentUserId = request.user!.sub;
    const result = await this.walletService.topUpAgentCash({
      agentUserId,
      actorUserId: agentUserId,
      customerPhone: String(dto?.phone ?? ''),
      amount: String(dto?.amount ?? ''),
    });
    const customerView = await this.walletService.getWalletView(result.customerUserId, 1, 10);
    const agentView = await this.walletService.getWalletView(agentUserId, 1, 1);
    return {
      ...customerView,
      transactionId: result.transactionId,
      agentAvailable: agentView.available,
      agentHeld: agentView.held,
    };
  }
}
