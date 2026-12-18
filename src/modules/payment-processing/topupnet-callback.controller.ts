import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { PaymentProcessingService } from './payment-processing.service';

/**
 * US-14: public TopUpNet callback receiver. TopUpNet is an external caller,
 * so this endpoint has no JWT guard; ApplyBillerResult is idempotent.
 */
@Controller('callbacks/topupnet')
export class TopUpNetCallbackController {
  constructor(private readonly paymentsService: PaymentProcessingService) {}

  @Post()
  @HttpCode(200)
  callback(@Body() payload: Record<string, unknown>) {
    return this.paymentsService.handleTopUpNetCallback(payload ?? {});
  }
}
