import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm';

export enum WalletKind {
  USER = 'USER',
  SYSTEM = 'SYSTEM',
}

/** External-funds offset for simulated card top-ups (US-4). */
export const CARD_CLEARING_SYSTEM_CODE = 'CARD_CLEARING';
/** Seeded system wallets for completed payment settlement (D-17). */
export const FEE_INCOME_SYSTEM_CODE = 'FEE_INCOME';
export const BILLER_CLEARING_SYSTEM_CODE = 'BILLER_CLEARING';

@Entity('wallets')
export class Wallet {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'owner_user_id', type: 'uuid', nullable: true, unique: true })
  ownerUserId!: string | null;

  @Column({ type: 'varchar', length: 6 })
  kind!: WalletKind;

  @Column({ name: 'system_code', type: 'varchar', length: 20, nullable: true, unique: true })
  systemCode!: string | null;

  @Column({ type: 'char', length: 3, default: 'EGP' })
  currency!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
