export class UpdateFeeRuleDto {
  fixedFee?: string | null;
  percent?: string | null;
  minFee?: string | null;
  tierThreshold?: string | null;
  tierFeeBelow?: string | null;
  tierFeeAbove?: string | null;
  promotionStart?: string | null;
  promotionEnd?: string | null;
  active?: boolean;
}
