import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

/** D-5: AUTO blocks expire after the velocity window; MANUAL blocks wait for support. */
export enum BlockType {
  AUTO = 'AUTO',
  MANUAL = 'MANUAL',
}

@Entity('account_blocks')
export class AccountBlock {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  // Plain uuid column: no FK to another module's table (ADR-0003).
  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ name: 'block_type', type: 'varchar', length: 6 })
  blockType!: BlockType;

  @Column({ type: 'varchar', length: 120 })
  reason!: string;

  @Column({ name: 'starts_at', type: 'timestamptz' })
  startsAt!: Date;

  @Column({ name: 'expires_at', type: 'timestamptz', nullable: true })
  expiresAt!: Date | null;

  @Column({ name: 'created_by_user_id', type: 'uuid', nullable: true })
  createdByUserId!: string | null;

  @Column({ name: 'lifted_at', type: 'timestamptz', nullable: true })
  liftedAt!: Date | null;
}
