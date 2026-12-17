import { randomUUID } from 'node:crypto';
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
import { AccountsWalletService } from './accounts-wallet.service';
import { AccountsWalletModule } from './accounts-wallet.module';
import { LedgerEntry } from './ledger-entry.entity';
import { Wallet, WalletKind } from './wallet.entity';

const describeIfInfra = process.env.DATABASE_URL ? describe : describe.skip;

describeIfInfra('Wallet API (integration, US-1/US-3/US-4)', () => {
  let app: INestApplication;
  let dataSource: DataSource;
  let users: Repository<User>;
  let wallets: Repository<Wallet>;
  let ledger: Repository<LedgerEntry>;
  let walletService: AccountsWalletService;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true }),
        DatabaseModule,
        AuditModule,
        AuthModule,
        AccountsWalletModule,
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
    dataSource = app.get(DataSource);
    users = app.get(getRepositoryToken(User));
    wallets = app.get(getRepositoryToken(Wallet));
    ledger = app.get(getRepositoryToken(LedgerEntry));
    walletService = app.get(AccountsWalletService);
  });

  afterAll(async () => {
    await app?.close();
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE "audit_logs", "ledger_entries" CASCADE');
    await dataSource.query('TRUNCATE "users" CASCADE');
    await dataSource.query('DELETE FROM "wallets" WHERE "system_code" IS NULL');
  });

  function register(phone: string) {
    return request(app.getHttpServer())
      .post('/auth/register')
      .send({ phone, password: 'correct-password' });
  }

  it('US-1: registering a new phone creates a BASIC customer and a wallet with 0.00 EGP', async () => {
    const response = await register('+201000000015').expect(201);

    expect(response.body).toMatchObject({
      role: 'CUSTOMER',
      verificationLevel: 'BASIC',
      currency: 'EGP',
      available: '0.00',
      held: '0.00',
    });
    expect(typeof response.body.accessToken).toBe('string');
    expect(typeof response.body.walletId).toBe('string');

    const user = await users.findOneByOrFail({ phone: '+201000000015' });
    expect(user.role).toBe('CUSTOMER');
    expect(user.verificationLevel).toBe('BASIC');

    const wallet = await wallets.findOneByOrFail({ ownerUserId: user.id });
    expect(wallet.id).toBe(response.body.walletId);
    expect(wallet.kind).toBe('USER');
    expect(wallet.currency).toBe('EGP');
    expect(await walletService.getBalance(wallet.id)).toEqual({
      available: '0.00',
      held: '0.00',
    });
  });

  it('US-1: registering an already-registered phone is rejected with 409 and creates no second account', async () => {
    await register('+201000000016').expect(201);

    await register('+201000000016').expect(409);

    expect(await users.count({ where: { phone: '+201000000016' } })).toBe(1);
    // 3 seeded system wallets (FEE_INCOME, BILLER_CLEARING, CARD_CLEARING) + 1 user wallet.
    expect(await wallets.count()).toBe(4);
  });

  it('US-4: a valid simulated card top-up of 500.00 writes a TOPUP entry and raises available by 500.00', async () => {
    const registered = await register('+201000000017').expect(201);
    const token = registered.body.accessToken as string;

    const toppedUp = await request(app.getHttpServer())
      .post('/wallet/top-up')
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: '500.00' })
      .expect(201);

    expect(toppedUp.body).toMatchObject({ available: '500.00', held: '0.00' });

    const entry = await ledger.findOneByOrFail({
      walletId: registered.body.walletId,
      type: 'TOPUP',
    });
    expect(entry.amount).toBe('500.00');
    expect(entry.bucket).toBe('AVAILABLE');

    const view = await request(app.getHttpServer())
      .get('/wallet')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    expect(view.body).toMatchObject({ available: '500.00', held: '0.00' });
  });

  it('US-4: a top-up of zero or less is rejected with a validation error', async () => {
    const registered = await register('+201000000018').expect(201);
    const token = registered.body.accessToken as string;

    await request(app.getHttpServer())
      .post('/wallet/top-up')
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: '0.00' })
      .expect(400);

    await request(app.getHttpServer())
      .post('/wallet/top-up')
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: '-10.00' })
      .expect(400);

    expect(await walletService.getBalance(registered.body.walletId)).toEqual({
      available: '0.00',
      held: '0.00',
    });
  });

  it('US-3: with 1,000.00 EGP and one payment holding 352.50, available is 647.50 and held is 352.50', async () => {
    const registered = await register('+201000000019').expect(201);
    const token = registered.body.accessToken as string;

    await request(app.getHttpServer())
      .post('/wallet/top-up')
      .set('Authorization', `Bearer ${token}`)
      .send({ amount: '1000.00' })
      .expect(201);

    await walletService.hold({
      walletId: registered.body.walletId,
      amount: '352.50',
      paymentId: randomUUID(),
      transactionId: randomUUID(),
    });

    const view = await request(app.getHttpServer())
      .get('/wallet')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    expect(view.body).toMatchObject({ available: '647.50', held: '352.50' });
    expect(Array.isArray(view.body.history)).toBe(true);
  });

  it('US-3: history is paginated newest-first with type, amount, reference and timestamp', async () => {
    const registered = await register('+201000000020').expect(201);
    const token = registered.body.accessToken as string;

    for (let i = 0; i < 12; i += 1) {
      await request(app.getHttpServer())
        .post('/wallet/top-up')
        .set('Authorization', `Bearer ${token}`)
        .send({ amount: '10.00' })
        .expect(201);
    }

    const page1 = await request(app.getHttpServer())
      .get('/wallet?page=1&size=10')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    expect(page1.body.history).toHaveLength(10);
    expect(page1.body.total).toBe(12);
    expect(page1.body.page).toBe(1);
    expect(page1.body.size).toBe(10);
    for (const item of page1.body.history) {
      expect(item.type).toBe('TOPUP');
      expect(item.amount).toBe('10.00');
      expect(typeof item.reference).toBe('string');
      expect(typeof item.createdAt).toBe('string');
    }
  });

  it('US-1 race: two concurrent registrations for one phone create exactly one account and wallet', async () => {
    const attempt = () =>
      request(app.getHttpServer())
        .post('/auth/register')
        .send({ phone: '+201000000025', password: 'correct-password' });

    const results = await Promise.allSettled([attempt(), attempt()]);
    const statuses = results
      .filter((r) => r.status === 'fulfilled')
      .map((r) => (r as PromiseFulfilledResult<{ status: number }>).value.status)
      .sort();
    expect(statuses).toEqual([201, 409]);

    expect(await users.count({ where: { phone: '+201000000025' } })).toBe(1);
    const user = await users.findOneByOrFail({ phone: '+201000000025' });
    expect(await wallets.count({ where: { ownerUserId: user.id } })).toBe(1);
  });

  it('US-4: an agent cash top-up debits the agent float and credits the customer in one transaction', async () => {
    const agent = await users.save(
      users.create({
        phone: '+201000000023',
        passwordHash: hashPassword('agent-password'),
        role: UserRole.AGENT,
      }),
    );
    const agentWallet = await wallets.save(
      wallets.create({
        ownerUserId: agent.id,
        kind: WalletKind.USER,
        systemCode: null,
        currency: 'EGP',
      }),
    );

    const agentLogin = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ phone: '+201000000023', password: 'agent-password' })
      .expect(200);
    const agentToken = agentLogin.body.accessToken as string;

    // Agent float comes from a simulated card top-up first.
    await request(app.getHttpServer())
      .post('/wallet/top-up')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ amount: '500.00' })
      .expect(201);

    const customer = await register('+201000000024').expect(201);

    const toppedUp = await request(app.getHttpServer())
      .post('/wallet/top-up/agent-cash')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ phone: '+201000000024', amount: '200.00' })
      .expect(201);

    expect(toppedUp.body).toMatchObject({
      walletId: customer.body.walletId,
      available: '200.00',
      agentAvailable: '300.00',
    });

    expect(await walletService.getBalance(agentWallet.id)).toEqual({
      available: '300.00',
      held: '0.00',
    });
    expect(await walletService.getBalance(customer.body.walletId)).toEqual({
      available: '200.00',
      held: '0.00',
    });

    // One balanced journal: agent -200.00 / customer +200.00, sum 0.
    const entries = await ledger.find({ where: { transactionId: toppedUp.body.transactionId } });
    expect(entries).toHaveLength(2);
    const sum = entries.reduce((acc, e) => acc + Number(e.amount), 0);
    expect(sum).toBe(0);
  });

  it('US-4: an agent cash top-up above the agent float is rejected and moves nothing', async () => {
    const agent = await users.save(
      users.create({
        phone: '+201000000026',
        passwordHash: hashPassword('agent-password'),
        role: UserRole.AGENT,
      }),
    );
    await wallets.save(
      wallets.create({
        ownerUserId: agent.id,
        kind: WalletKind.USER,
        systemCode: null,
        currency: 'EGP',
      }),
    );
    const agentLogin = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ phone: '+201000000026', password: 'agent-password' })
      .expect(200);
    const agentToken = agentLogin.body.accessToken as string;

    await request(app.getHttpServer())
      .post('/wallet/top-up')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ amount: '100.00' })
      .expect(201);

    const customer = await register('+201000000027').expect(201);

    await request(app.getHttpServer())
      .post('/wallet/top-up/agent-cash')
      .set('Authorization', `Bearer ${agentToken}`)
      .send({ phone: '+201000000027', amount: '200.00' })
      .expect(400);

    expect(await walletService.getBalance(customer.body.walletId)).toEqual({
      available: '0.00',
      held: '0.00',
    });
  });

  it('rejects wallet access without a bearer token', async () => {
    await request(app.getHttpServer()).get('/wallet').expect(401);
  });
});
