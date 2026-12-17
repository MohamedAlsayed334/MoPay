import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { DatabaseModule } from '../platform/database/database.module';
import { FeeRule } from './fee-rule.entity';
import { FeesModule } from './fees.module';
import { FeesService } from './fees.service';

const describeIfInfra = process.env.DATABASE_URL ? describe : describe.skip;

const PROMOTED_BILLER = '33333333-3333-3333-3333-333333333333';
const OTHER_BILLER = '44444444-4444-4444-4444-444444444444';

describeIfInfra('Fees & Commissions (integration)', () => {
  let app: INestApplication;
  let service: FeesService;
  let feeRules: Repository<FeeRule>;
  let dataSource: DataSource;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [ConfigModule.forRoot({ isGlobal: true }), DatabaseModule, FeesModule],
    }).compile();
    app = moduleFixture.createNestApplication();
    await app.init();
    service = app.get(FeesService);
    feeRules = app.get(getRepositoryToken(FeeRule));
    dataSource = app.get(DataSource);
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    await dataSource.query('DELETE FROM "fee_rules" WHERE "biller_service_id" IS NOT NULL');
  });

  it('migration seeds the US-16 defaults and calculates them against real Postgres', async () => {
    await expect(service.calculateFee({ category: 'ELECTRICITY', amount: '75.00' })).resolves.toBe('2.50');
    await expect(service.calculateFee({ category: 'WATER', amount: '75.00' })).resolves.toBe('2.50');
    await expect(service.calculateFee({ category: 'MOBILE', amount: '100.00' })).resolves.toBe('1.50');
    await expect(service.calculateFee({ category: 'MOBILE', amount: '20.00' })).resolves.toBe('1.00');
    await expect(service.calculateFee({ category: 'INTERNET', amount: '200.00' })).resolves.toBe('2.00');
    await expect(service.calculateFee({ category: 'INTERNET', amount: '200.01' })).resolves.toBe('4.00');
    expect(service.calculateCommission('2.50')).toBe('1.00');
  });

  it('a promotion row zeroes the fee for that biller only, inside its window', async () => {
    const start = new Date(Date.now() - 60000);
    const end = new Date(Date.now() + 60000);
    await feeRules.save(
      feeRules.create({
        billerServiceId: PROMOTED_BILLER,
        category: 'MOBILE',
        ruleType: 'PROMOTION',
        promotionStart: start,
        promotionEnd: end,
        active: true,
      }),
    );
    await expect(
      service.calculateFee({ category: 'MOBILE', billerServiceId: PROMOTED_BILLER, amount: '100.00', at: new Date() }),
    ).resolves.toBe('0.00');
    await expect(
      service.calculateFee({ category: 'MOBILE', billerServiceId: OTHER_BILLER, amount: '100.00', at: new Date() }),
    ).resolves.toBe('1.50');
    await expect(
      service.calculateFee({
        category: 'MOBILE',
        billerServiceId: PROMOTED_BILLER,
        amount: '100.00',
        at: new Date(end.getTime() + 60000),
      }),
    ).resolves.toBe('1.50');
  });
});
