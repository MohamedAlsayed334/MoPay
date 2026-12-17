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
