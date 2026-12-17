import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import request from 'supertest';
import { Repository } from 'typeorm';
import { DatabaseModule } from '../platform/database/database.module';
import { AdminModule } from '../admin/admin.module';
import { AuthModule } from './auth.module';
import { hashPassword } from './password';
import { User } from './user.entity';
import { UserRole } from './user-role.enum';

const describeIfInfra = process.env.DATABASE_URL ? describe : describe.skip;

describeIfInfra('Auth (integration)', () => {
  let app: INestApplication;
  let jwt: JwtService;
  let users: Repository<User>;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        DatabaseModule,
        AuthModule,
        AdminModule,
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
    jwt = app.get(JwtService);
    users = app.get(getRepositoryToken(User));
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    await users.query('TRUNCATE "users" CASCADE');
  });

  it('POST /auth/login returns a token carrying the user role for valid credentials', async () => {
    await users.save(
      users.create({
        phone: '+201000000001',
        passwordHash: hashPassword('correct-password'),
        role: UserRole.CUSTOMER,
      }),
    );

    const response = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ phone: '+201000000001', password: 'correct-password' })
      .expect(200);

    expect(response.body.role).toBe('CUSTOMER');
    expect(typeof response.body.accessToken).toBe('string');

    const payload = jwt.verify(response.body.accessToken) as {
      sub: string;
      role: string;
      phone: string;
    };
    expect(payload.role).toBe('CUSTOMER');
    expect(payload.sub).toEqual(expect.any(String));
  });

  it('rejects a customer token calling an admin/support endpoint with 403', async () => {
    await users.save(
      users.create({
        phone: '+201000000002',
        passwordHash: hashPassword('customer-pass'),
        role: UserRole.CUSTOMER,
      }),
    );

    const login = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ phone: '+201000000002', password: 'customer-pass' })
      .expect(200);

    await request(app.getHttpServer())
      .get('/admin/ping')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .expect(403);
  });

  it('allows an admin token to call an admin/support endpoint', async () => {
    await users.save(
      users.create({
        phone: '+201000000099',
        passwordHash: hashPassword('admin-pass'),
        role: UserRole.ADMIN,
      }),
    );

    const login = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ phone: '+201000000099', password: 'admin-pass' })
      .expect(200);

    const response = await request(app.getHttpServer())
      .get('/admin/ping')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .expect(200);

    expect(response.body).toEqual({ ok: true });
  });

  it('rejects login with invalid credentials', async () => {
    await users.save(
      users.create({
        phone: '+201000000003',
        passwordHash: hashPassword('real-password'),
        role: UserRole.CUSTOMER,
      }),
    );

    await request(app.getHttpServer())
      .post('/auth/login')
      .send({ phone: '+201000000003', password: 'wrong-password' })
      .expect(401);
  });

  it('allows a support token to call an admin/support endpoint', async () => {
    await users.save(
      users.create({
        phone: '+201000000077',
        passwordHash: hashPassword('support-pass'),
        role: UserRole.SUPPORT,
      }),
    );

    const login = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ phone: '+201000000077', password: 'support-pass' })
      .expect(200);

    await request(app.getHttpServer())
      .get('/admin/ping')
      .set('Authorization', `Bearer ${login.body.accessToken}`)
      .expect(200);
  });
});
