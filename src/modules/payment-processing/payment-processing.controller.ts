import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard, AuthenticatedRequest } from '../auth/jwt-auth.guard';
import { PayDto } from './dto/pay.dto';
import { RequestRefundDto } from './dto/request-refund.dto';
import { PaymentProcessingService } from './payment-processing.service';

@Controller('payments')
@UseGuards(JwtAuthGuard)
export class PaymentProcessingController {
  constructor(private readonly paymentsService: PaymentProcessingService) {}

  /** US-10/HC1: pay command with requester-scoped Idempotency-Key. */
  @Post()
  pay(
    @Req() request: AuthenticatedRequest,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @Body() dto: PayDto,
  ) {
    return this.paymentsService.pay(
      request.user!.sub,
      dto ?? {},
      idempotencyKey,
    );
  }

  /** US-27: request a refund of my own Completed payment (PENDING only). */
  @Post(':reference/refunds')
  requestRefund(
    @Req() request: AuthenticatedRequest,
    @Param('reference') reference: string,
    @Body() dto: RequestRefundDto,
  ) {
    return this.paymentsService.requestRefund(
      reference,
      request.user!.sub,
      dto?.reason,
    );
  }

  /** US-30: status read; Unknown -> PROCESSING with a message, other's -> 404. */
  @Get(':reference')
  getPayment(
    @Req() request: AuthenticatedRequest,
    @Param('reference') reference: string,
  ) {
    return this.paymentsService.getPaymentStatusForUser(
      reference,
      request.user!.sub,
    );
  }
}
