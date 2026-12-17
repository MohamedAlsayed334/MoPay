import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import { DataSource, Repository } from 'typeorm';
import { SeedDefaultConfig1765900900000 } from '../../database/migrations/1765900900000-SeedDefaultConfig';
import { AccountsWalletModule } from '../accounts-wallet/accounts-wallet.module';
import { AuthModule } from '../auth/auth.module';
import { hashPassword } from '../auth/password';
import { User } from '../auth/user.entity';
import { UserRole } from '../auth/user-role.enum';
import { VerificationLevel } from '../auth/verification-level.enum';
import { FeesModule } from '../fees/fees.module';
import { FeesService } from '../fees/fees.service';
import { AuditModule } from '../platform/audit/audit.module';
import { CONFIG_PORT, ConfigPort } from '../platform/config/config.port';
import { PlatformConfigModule } from '../platform/config/platform-config.module';
import { DatabaseModule } from '../platform/database/database.module';
import { AdminModule } from './admin.module';

const describeIfInfra = process.env.DATABASE_URL ? describe : describe.skip;

describeIfInfra('Admin config and verification API (integration, US-2/US-24)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let users: Repository<User>;
  let configPort: ConfigPort;
  let fees: FeesService;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        DatabaseModule,
        AuditModule,
        PlatformConfigModule,
        AuthModule,
        AccountsWalletModule,
        FeesModule,
        AdminModule,
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
    dataSource = app.get(DataSource);
    users = app.get(getRepositoryToken(User));
    configPort = app.get<ConfigPort>(CONFIG_PORT);
    fees = app.get(FeesService);

    const runner = dataSource.createQueryRunner();
    await runner.connect();
    await new SeedDefaultConfig1765900900000().up(runner);
    await runner.release();
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    await dataSource.query(
      'TRUNCATE "audit_logs", "users" CASCADE',
    );
    await dataSource.query(`
      UPDATE "config_settings"
      SET "value" = CASE "key"
        WHEN 'daily_limit_basic' THEN '5000'
        WHEN 'daily_limit_verified' THEN '30000'
        ELSE "value"
      END,
      "updated_by" = NULL
    `);
  });

  afterEach(async () => {
    await dataSource.query(
      `UPDATE "fee_rules" SET "fixed_fee" = 2.50 WHERE "id" = $1`,
      ['00000000-0000-0000-0000-000000000201'],
    );
  });

  async function loginAs(
    phone: string,
    role: UserRole,
    verificationLevel = VerificationLevel.BASIC,
  ): Promise<{ token: string; userId: string }> {
    const user = await users.save(
      users.create({
        phone,
        passwordHash: hashPassword('admin-password'),
        role,
        verificationLevel,
      }),
    );
    const login = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ phone, password: 'admin-password' })
      .expect(200);
    return { token: login.body.accessToken as string, userId: user.id };
  }

  it('US-24/NFR-8: admin edits daily_limit_basic from 5000 to 6000, CONFIG_PORT sees it with no restart, and the change is audited', async () => {
    const admin = await loginAs('+2010000000331', UserRole.ADMIN);
    await expect(configPort.get('daily_limit_basic')).resolves.toBe('5000');
    await expect(configPort.get('daily_limit_verified')).resolves.toBe('30000');

    const response = await request(app.getHttpServer())
      .patch('/admin/config/daily_limit_basic')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ value: '6000' })
      .expect(200);

    expect(response.body).toMatchObject({
      key: 'daily_limit_basic',
      value: '6000',
    });
    await expect(configPort.get('daily_limit_basic')).resolves.toBe('6000');

    const auditRows = await dataSource.query(
      'SELECT "actor_user_id", "action", "entity_type", "entity_id", "details" FROM "audit_logs" WHERE "action" = $1',
      ['CONFIG_UPDATED'],
    );
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0]).toMatchObject({
      actor_user_id: admin.userId,
      action: 'CONFIG_UPDATED',
      entity_type: 'ConfigSetting',
      entity_id: 'daily_limit_basic',
    });
    expect(auditRows[0].details).toMatchObject({
      key: 'daily_limit_basic',
      oldValue: '5000',
      newValue: '6000',
    });
  });

  it('US-2: admin marks a BASIC customer VERIFIED and the change is audited; an unknown user is 404', async () => {
    const admin = await loginAs('+2010000000332', UserRole.ADMIN);
    const customer = await loginAs('+2010000000333', UserRole.CUSTOMER);
    await expect(
      users.findOneByOrFail({ id: customer.userId }),
    ).resolves.toMatchObject({
      verificationLevel: VerificationLevel.BASIC,
    });

    const response = await request(app.getHttpServer())
      .post(`/admin/users/${customer.userId}/verify`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({})
      .expect(200);

    expect(response.body).toMatchObject({
      userId: customer.userId,
      verificationLevel: VerificationLevel.VERIFIED,
    });
    await expect(
      users.findOneByOrFail({ id: customer.userId }),
    ).resolves.toMatchObject({
      verificationLevel: VerificationLevel.VERIFIED,
    });

    const auditRows = await dataSource.query(
      'SELECT "actor_user_id", "action", "entity_type", "entity_id", "details" FROM "audit_logs" WHERE "action" = $1',
      ['USER_VERIFIED'],
    );
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0]).toMatchObject({
      actor_user_id: admin.userId,
      action: 'USER_VERIFIED',
      entity_type: 'User',
      entity_id: customer.userId,
    });
    expect(auditRows[0].details).toMatchObject({
      previousVerificationLevel: VerificationLevel.BASIC,
      verificationLevel: VerificationLevel.VERIFIED,
    });

    await request(app.getHttpServer())
      .post('/admin/users/00000000-0000-0000-0000-000000000099/verify')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({})
      .expect(404);
  });

  it('US-24: rejects invalid limit values and keeps the old value', async () => {
    const admin = await loginAs('+2010000000338', UserRole.ADMIN);

    for (const value of ['-500', 'abc', '0']) {
      await request(app.getHttpServer())
        .patch('/admin/config/daily_limit_basic')
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ value })
        .expect(400);
    }

    await expect(configPort.get('daily_limit_basic')).resolves.toBe('5000');
  });

  it('US-2: repeated verify of an already VERIFIED customer writes no extra audit row', async () => {
    const admin = await loginAs('+2010000000339', UserRole.ADMIN);
    const customer = await loginAs('+2010000000340', UserRole.CUSTOMER);

    await request(app.getHttpServer())
      .post(`/admin/users/${customer.userId}/verify`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({})
      .expect(200);
    const second = await request(app.getHttpServer())
      .post(`/admin/users/${customer.userId}/verify`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({})
      .expect(200);

    expect(second.body).toMatchObject({
      userId: customer.userId,
      verificationLevel: VerificationLevel.VERIFIED,
    });
    const auditRows = await dataSource.query(
      'SELECT "action" FROM "audit_logs" WHERE "action" = $1',
      ['USER_VERIFIED'],
    );
    expect(auditRows).toHaveLength(1);
  });

  it('US-24: admin edits a fee rule, the next fee uses it, and the change is audited; non-admins get 403', async () => {
    const admin = await loginAs('+2010000000341', UserRole.ADMIN);
    const customer = await loginAs('+2010000000342', UserRole.CUSTOMER);
    const support = await loginAs('+2010000000343', UserRole.SUPPORT);
    const ruleId = '00000000-0000-0000-0000-000000000201';

    await expect(
      fees.calculateFee({ category: 'ELECTRICITY', amount: '75.00' }),
    ).resolves.toBe('2.50');

    const response = await request(app.getHttpServer())
      .patch(`/admin/fee-rules/${ruleId}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ fixedFee: '3.25' })
      .expect(200);

    expect(response.body).toMatchObject({ id: ruleId, fixedFee: '3.25' });
    await expect(
      fees.calculateFee({ category: 'ELECTRICITY', amount: '75.00' }),
    ).resolves.toBe('3.25');

    const auditRows = await dataSource.query(
      'SELECT "actor_user_id", "action", "entity_type", "entity_id", "details" FROM "audit_logs" WHERE "action" = $1',
      ['FEE_RULE_UPDATED'],
    );
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0]).toMatchObject({
      actor_user_id: admin.userId,
      action: 'FEE_RULE_UPDATED',
      entity_type: 'FeeRule',
      entity_id: ruleId,
    });
    expect(auditRows[0].details).toMatchObject({
      ruleId,
      oldValues: { fixedFee: '2.50' },
      newValues: { fixedFee: '3.25' },
    });

    await request(app.getHttpServer())
      .patch(`/admin/fee-rules/${ruleId}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ fixedFee: '-1' })
      .expect(400);
    await request(app.getHttpServer())
      .patch('/admin/fee-rules/00000000-0000-0000-0000-000000000999')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ fixedFee: '3.25' })
      .expect(404);

    for (const token of [customer.token, support.token]) {
      await request(app.getHttpServer())
        .patch(`/admin/fee-rules/${ruleId}`)
        .set('Authorization', `Bearer ${token}`)
        .send({ fixedFee: '9.99' })
        .expect(403);
    }
    await expect(
      fees.calculateFee({ category: 'ELECTRICITY', amount: '75.00' }),
    ).resolves.toBe('3.25');
  });

  it('US-24: rejects fee rule edits that leave the rule type broken or the promotion window inverted', async () => {
    const admin = await loginAs('+2010000000344', UserRole.ADMIN);
    const fixedId = '00000000-0000-0000-0000-000000000201';
    const tieredId = '00000000-0000-0000-0000-000000000204';
    const promoId = '00000000-0000-0000-0000-000000000299';

    await request(app.getHttpServer())
      .patch(`/admin/fee-rules/${fixedId}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ fixedFee: null })
      .expect(400);
    await request(app.getHttpServer())
      .patch(`/admin/fee-rules/${tieredId}`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ tierFeeAbove: null })
      .expect(400);

    await dataSource.query(
      `INSERT INTO "fee_rules" (
        "id", "biller_service_id", "category", "rule_type",
        "promotion_start", "promotion_end", "active"
      ) VALUES ($1, $2, 'MOBILE', 'PROMOTION', now(), now() + interval '1 hour', true)`,
      [promoId, '33333333-3333-3333-3333-333333333333'],
    );
    try {
      await request(app.getHttpServer())
        .patch(`/admin/fee-rules/${promoId}`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ promotionEnd: new Date(Date.now() - 3600000).toISOString() })
        .expect(400);
      await request(app.getHttpServer())
        .patch(`/admin/fee-rules/${promoId}`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ promotionStart: null })
        .expect(400);
    } finally {
      await dataSource.query('DELETE FROM "fee_rules" WHERE "id" = $1', [
        promoId,
      ]);
    }

    await expect(
      fees.calculateFee({ category: 'ELECTRICITY', amount: '75.00' }),
    ).resolves.toBe('2.50');
    await expect(
      fees.calculateFee({ category: 'INTERNET', amount: '200.00' }),
    ).resolves.toBe('2.00');
    const auditRows = await dataSource.query(
      'SELECT "action" FROM "audit_logs" WHERE "action" = $1',
      ['FEE_RULE_UPDATED'],
    );
    expect(auditRows).toHaveLength(0);
  });

  it('US-2/US-24: customer and SUPPORT tokens get 403 on both admin routes', async () => {
    const admin = await loginAs('+2010000000334', UserRole.ADMIN);
    const customer = await loginAs('+2010000000335', UserRole.CUSTOMER);
    const support = await loginAs('+2010000000336', UserRole.SUPPORT);
    const target = await loginAs('+2010000000337', UserRole.CUSTOMER);
    expect(admin.token).toBeTruthy();

    for (const token of [customer.token, support.token]) {
      await request(app.getHttpServer())
        .patch('/admin/config/daily_limit_basic')
        .set('Authorization', `Bearer ${token}`)
        .send({ value: '6000' })
        .expect(403);

      await request(app.getHttpServer())
        .post(`/admin/users/${target.userId}/verify`)
        .set('Authorization', `Bearer ${token}`)
        .send({})
        .expect(403);
    }

    await expect(configPort.get('daily_limit_basic')).resolves.toBe('5000');
    await expect(
      users.findOneByOrFail({ id: target.userId }),
    ).resolves.toMatchObject({
      verificationLevel: VerificationLevel.BASIC,
    });
  });
});
