import { Controller, Get, Param, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard, AuthenticatedRequest } from '../auth/jwt-auth.guard';
import { PaymentProcessingService } from './payment-processing.service';

@Controller('payments')
@UseGuards(JwtAuthGuard)
export class PaymentProcessingController {
  constructor(private readonly paymentsService: PaymentProcessingService) {}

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
