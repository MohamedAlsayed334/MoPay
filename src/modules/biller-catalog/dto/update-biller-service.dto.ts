import { RequiredField } from '../biller-service.entity';

export class UpdateBillerServiceDto {
  name?: string;
  code?: string;
  category?: string;
  requiredFields?: Array<RequiredField | string>;
  minAmount?: string | null;
  maxAmount?: string | null;
}
