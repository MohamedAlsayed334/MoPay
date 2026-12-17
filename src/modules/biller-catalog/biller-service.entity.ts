import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Biller } from './biller.entity';

/** One input field a customer must supply for this service (US-7). */
export interface RequiredField {
  name: string;
  label: string;
}

@Entity('biller_services')
export class BillerService {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'biller_id', type: 'uuid' })
  billerId!: string;

  @ManyToOne(() => Biller, (biller) => biller.services)
  @JoinColumn({ name: 'biller_id' })
  biller!: Biller;

  @Column({ type: 'varchar', length: 100 })
  name!: string;

  @Column({ type: 'varchar', length: 50 })
  code!: string;

  @Column({ type: 'varchar', length: 30 })
  category!: string;

  @Column({ name: 'required_fields', type: 'jsonb', default: [] })
  requiredFields!: RequiredField[];

  @Column({
    name: 'min_amount',
    type: 'numeric',
    precision: 18,
    scale: 2,
    nullable: true,
  })
  minAmount!: string | null;

  @Column({
    name: 'max_amount',
    type: 'numeric',
    precision: 18,
    scale: 2,
    nullable: true,
  })
  maxAmount!: string | null;

  @Column({ name: 'is_active', type: 'boolean', default: true })
  isActive!: boolean;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}
