import {
  Body,
  Controller,
  Param,
  Patch,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard, AuthenticatedRequest } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { UserRole } from '../auth/user-role.enum';
import { BillerCatalogService } from './biller-catalog.service';
import { CreateBillerDto } from './dto/create-biller.dto';
import { CreateBillerServiceDto } from './dto/create-biller-service.dto';
import { UpdateBillerDto } from './dto/update-biller.dto';

/** US-6: admin manages billers and their services. */
@Controller('admin/billers')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
export class AdminBillersController {
  constructor(private readonly catalog: BillerCatalogService) {}

  @Post()
  createBiller(@Body() dto: CreateBillerDto) {
    return this.catalog.createBiller({
      name: dto?.name,
      code: dto?.code,
    });
  }

  @Post(':billerId/services')
  createService(
    @Param('billerId') billerId: string,
    @Body() dto: CreateBillerServiceDto,
  ) {
    return this.catalog.createService(billerId, {
      name: dto?.name,
      code: dto?.code,
      category: dto?.category,
      requiredFields: dto?.requiredFields,
      minAmount: dto?.minAmount,
      maxAmount: dto?.maxAmount,
    });
  }

  @Patch(':billerId')
  updateBiller(
    @Param('billerId') billerId: string,
    @Body() dto: UpdateBillerDto,
  ) {
    return this.catalog.updateBiller(billerId, {
      name: dto?.name,
      code: dto?.code,
      isActive: dto?.isActive,
    });
  }

  @Post(':billerId/disable')
  disableBiller(
    @Req() request: AuthenticatedRequest,
    @Param('billerId') billerId: string,
  ) {
    return this.catalog.disableBiller(billerId, request.user?.sub ?? null);
  }
}
