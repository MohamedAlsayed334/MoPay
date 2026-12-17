import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import { DataSource, Repository } from 'typeorm';
import { DatabaseModule } from '../platform/database/database.module';
import { AuditModule } from '../platform/audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { hashPassword } from '../auth/password';
import { User } from '../auth/user.entity';
import { UserRole } from '../auth/user-role.enum';
import { BillerCatalogModule } from './biller-catalog.module';
import { BillerCatalogService } from './biller-catalog.service';

const describeIfInfra = process.env.DATABASE_URL ? describe : describe.skip;

describeIfInfra('Biller catalog API (integration, US-6/US-7)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let users: Repository<User>;
  let catalog: BillerCatalogService;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        DatabaseModule,
        AuditModule,
        AuthModule,
        BillerCatalogModule,
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
    dataSource = app.get(DataSource);
    users = app.get(getRepositoryToken(User));
    catalog = app.get(BillerCatalogService);
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    await dataSource.query(
      'TRUNCATE "biller_services", "billers", "audit_logs" CASCADE',
    );
    await dataSource.query('TRUNCATE "users" CASCADE');
  });

  async function loginAs(phone: string, role: UserRole): Promise<string> {
    await users.save(
      users.create({
        phone,
        passwordHash: hashPassword('catalog-password'),
        role,
      }),
    );
    const login = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ phone, password: 'catalog-password' })
      .expect(200);
    return login.body.accessToken as string;
  }

  async function createBillerWithService(
    adminToken: string,
    code: string,
  ): Promise<{ billerId: string; serviceId: string }> {
    const biller = await request(app.getHttpServer())
      .post('/admin/billers')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: `Biller ${code}`, code })
      .expect(201);

    const service = await request(app.getHttpServer())
      .post(`/admin/billers/${biller.body.id}/services`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        name: 'Electricity bill',
        code: `${code}_ELEC`,
        category: 'ELECTRICITY',
        requiredFields: [
          { name: 'meterNumber', label: 'Meter number' },
          'accountRef',
        ],
        minAmount: '10.00',
        maxAmount: '5000.00',
      })
      .expect(201);

    return { billerId: biller.body.id, serviceId: service.body.id };
  }

  it('US-6/US-7: admin adds a biller with a service and its input fields, then it appears in the public catalog', async () => {
    const adminToken = await loginAs('+201000000031', UserRole.ADMIN);

    const { billerId, serviceId } = await createBillerWithService(
      adminToken,
      'ELECTROCO',
    );

    const listing = await request(app.getHttpServer())
      .get('/billers')
      .expect(200);

    expect(Array.isArray(listing.body)).toBe(true);
    const biller = listing.body.find((b: { id: string }) => b.id === billerId);
    expect(biller).toMatchObject({
      name: 'Biller ELECTROCO',
      code: 'ELECTROCO',
      isActive: true,
    });
    expect(biller.services).toHaveLength(1);
    expect(biller.services[0]).toMatchObject({
      id: serviceId,
      name: 'Electricity bill',
      code: 'ELECTROCO_ELEC',
      category: 'ELECTRICITY',
      minAmount: '10.00',
      maxAmount: '5000.00',
      isActive: true,
    });
    // Plain string field names normalize to { name, label } objects.
    expect(biller.services[0].requiredFields).toEqual([
      { name: 'meterNumber', label: 'Meter number' },
      { name: 'accountRef', label: 'accountRef' },
    ]);

    await expect(catalog.assertActiveForNewWork(serviceId)).resolves.toBeUndefined();
  });

  it('US-6: a non-admin token on an admin endpoint is rejected with 403', async () => {
    const customerToken = await loginAs('+201000000032', UserRole.CUSTOMER);

    await request(app.getHttpServer())
      .post('/admin/billers')
      .set('Authorization', `Bearer ${customerToken}`)
      .send({ name: 'Nope', code: 'NOPE' })
      .expect(403);

    const listing = await request(app.getHttpServer())
      .get('/billers')
      .expect(200);
    expect(listing.body).toEqual([]);
  });

  it('US-6/US-7: disabling a biller hides it from the public catalog and rejects new work with BILLER_DISABLED, while other active billers still pass', async () => {
    const adminToken = await loginAs('+201000000033', UserRole.ADMIN);
    const disabled = await createBillerWithService(adminToken, 'AQUACO');
    const active = await createBillerWithService(adminToken, 'TOPUPNET');

    await request(app.getHttpServer())
      .post(`/admin/billers/${disabled.billerId}/disable`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({})
      .expect(201);

    const listing = await request(app.getHttpServer())
      .get('/billers')
      .expect(200);
    expect(listing.body.map((b: { code: string }) => b.code)).toEqual([
      'TOPUPNET',
    ]);

    // The disable is audited in the same transaction (US-25).
    const auditRows = await dataSource.query(
      'SELECT "action", "entity_type", "entity_id" FROM "audit_logs" WHERE "entity_id" = $1 AND "action" = $2',
      [disabled.billerId, 'BILLER_DISABLED'],
    );
    expect(auditRows).toHaveLength(1);
    expect(auditRows[0]).toMatchObject({
      action: 'BILLER_DISABLED',
      entity_type: 'Biller',
    });

    await expect(
      catalog.assertActiveForNewWork(disabled.serviceId),
    ).rejects.toMatchObject({ code: 'BILLER_DISABLED' });
    await expect(
      catalog.assertActiveForNewWork(active.serviceId),
    ).resolves.toBeUndefined();
  });

  it('US-6: adding a service to a missing biller is 404, and asserting a missing service is NotFound', async () => {
    const adminToken = await loginAs('+201000000034', UserRole.ADMIN);

    await request(app.getHttpServer())
      .post('/admin/billers/00000000-0000-0000-0000-000000000099/services')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ name: 'X', code: 'X', category: 'ELECTRICITY' })
      .expect(404);

    await expect(
      catalog.assertActiveForNewWork('00000000-0000-0000-0000-000000000099'),
    ).rejects.toMatchObject({ status: 404 });
  });
});
