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
