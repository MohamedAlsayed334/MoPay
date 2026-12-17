import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import { DataSource, Repository } from 'typeorm';
import { AccountsWalletModule } from '../accounts-wallet/accounts-wallet.module';
import { AuthModule } from '../auth/auth.module';
import { hashPassword } from '../auth/password';
import { User } from '../auth/user.entity';
import { UserRole } from '../auth/user-role.enum';
import { VerificationLevel } from '../auth/verification-level.enum';
import { AuditModule } from '../platform/audit/audit.module';
import { ConfigSetting } from '../platform/config/config-setting.entity';
import { CONFIG_PORT, ConfigPort } from '../platform/config/config.port';
import { PlatformConfigModule } from '../platform/config/platform-config.module';
import { DatabaseModule } from '../platform/database/database.module';
import { AdminModule } from './admin.module';

const describeIfInfra = process.env.DATABASE_URL ? describe : describe.skip;

describeIfInfra('Admin config and verification API (integration, US-2/US-24)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let users: Repository<User>;
  let configRepo: Repository<ConfigSetting>;
  let configPort: ConfigPort;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        DatabaseModule,
        AuditModule,
        PlatformConfigModule,
        AuthModule,
        AccountsWalletModule,
        AdminModule,
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
    dataSource = app.get(DataSource);
    users = app.get(getRepositoryToken(User));
    configRepo = dataSource.getRepository(ConfigSetting);
    configPort = app.get<ConfigPort>(CONFIG_PORT);
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    await dataSource.query(
      'TRUNCATE "audit_logs", "config_settings", "users" CASCADE',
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
    await configRepo.save(
      configRepo.create({
        key: 'daily_limit_basic',
        value: '5000',
        updatedBy: null,
      }),
    );
    await expect(configPort.get('daily_limit_basic')).resolves.toBe('5000');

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

  it('US-2/US-24: customer and SUPPORT tokens get 403 on both admin routes', async () => {
    const admin = await loginAs('+2010000000334', UserRole.ADMIN);
    const customer = await loginAs('+2010000000335', UserRole.CUSTOMER);
    const support = await loginAs('+2010000000336', UserRole.SUPPORT);
    const target = await loginAs('+2010000000337', UserRole.CUSTOMER);
    await configRepo.save(
      configRepo.create({
        key: 'daily_limit_basic',
        value: '5000',
        updatedBy: null,
      }),
    );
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
