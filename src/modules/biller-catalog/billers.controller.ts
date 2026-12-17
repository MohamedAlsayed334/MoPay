import { Controller, Get } from '@nestjs/common';
import { BillerCatalogService } from './biller-catalog.service';

/** US-7: public catalog listing (no auth). */
@Controller('billers')
export class BillersController {
  constructor(private readonly catalog: BillerCatalogService) {}

  @Get()
  list() {
    return this.catalog.listActiveCatalog();
  }
}
