import { RequiredField } from '../biller-service.entity';

export class CreateBillerServiceDto {
  name!: string;
  code!: string;
  category!: string;
  /** `{name,label}` objects or plain field-name strings (normalized in the service). */
  requiredFields?: Array<RequiredField | string>;
  minAmount?: string;
  maxAmount?: string;
}
