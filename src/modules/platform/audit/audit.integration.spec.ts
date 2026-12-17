import { randomUUID } from 'node:crypto';
import dataSource from '../../../database/data-source';
import { AuditLog } from './audit-log.entity';
import { TypeOrmAuditPort } from './typeorm-audit.port';

const describeIfInfra = process.env.DATABASE_URL ? describe : describe.skip;

describeIfInfra('Audit port (caller transaction)', () => {
  const audit = new TypeOrmAuditPort();

  beforeAll(async () => {
    await dataSource.initialize();
    await dataSource.runMigrations();
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  afterEach(async () => {
    // DELETE is blocked by the append-only trigger; TRUNCATE is the
    // test-only cleanup path.
    await dataSource.query('TRUNCATE "audit_logs"');
  });

  it('commits the audit row with the caller transaction', async () => {
    const entityId = randomUUID();

    await dataSource.transaction(async (manager) => {
      await audit.record(manager, {
        action: 'CONFIG_UPDATED',
        entityType: 'ConfigSetting',
        entityId,
        reason: 'admin raised daily limit',
      });
    });

    const rows = await dataSource.getRepository(AuditLog).find({
      where: { entityId },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe('CONFIG_UPDATED');
    expect(rows[0].reason).toBe('admin raised daily limit');
    expect(rows[0].actorUserId).toBeNull();
    expect(rows[0].createdAt).toBeInstanceOf(Date);
  });

  it('rolls back the audit row when the caller transaction rolls back', async () => {
    const entityId = randomUUID();

    await expect(
      dataSource.transaction(async (manager) => {
        await audit.record(manager, {
          actorUserId: randomUUID(),
          action: 'PAYMENT_COMPLETED',
          entityType: 'Payment',
          entityId,
          reason: 'biller confirmed',
          details: { amount: '350.00' },
        });
        throw new Error('caller business failure');
      }),
    ).rejects.toThrow('caller business failure');

    const rows = await dataSource.getRepository(AuditLog).find({
      where: { entityId },
    });
    expect(rows).toHaveLength(0);
  });

  it('rejects updates and deletes at the DB level (append-only, US-25)', async () => {
    const entityId = randomUUID();
    await dataSource.transaction(async (manager) => {
      await audit.record(manager, {
        action: 'CONFIG_UPDATED',
        entityType: 'ConfigSetting',
        entityId,
        reason: 'seed row for mutation check',
      });
    });
    const repo = dataSource.getRepository(AuditLog);
    const row = await repo.findOneByOrFail({ entityId });

    await expect(
      repo.update(row.id, { reason: 'tampered' }),
    ).rejects.toThrow(/append-only/);
    await expect(repo.delete(row.id)).rejects.toThrow(/append-only/);
    await expect(repo.findOneByOrFail({ id: row.id })).resolves.toMatchObject({
      reason: 'seed row for mutation check',
    });
  });
});
