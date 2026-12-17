import { Body, Controller, Post, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard, AuthenticatedRequest } from '../auth/jwt-auth.guard';
import { CreateInquiryDto } from './dto/create-inquiry.dto';
import { InquiryService } from './inquiries.service';

@Controller('inquiries')
@UseGuards(JwtAuthGuard)
export class InquiriesController {
  constructor(private readonly inquiriesService: InquiryService) {}

  /** US-8: bill inquiry returns the 10-minute amount/fee/total snapshot. */
  @Post()
  inquire(
    @Req() request: AuthenticatedRequest,
    @Body() dto: CreateInquiryDto,
  ) {
    return this.inquiriesService.inquire(request.user!.sub, dto ?? {});
  }
}
