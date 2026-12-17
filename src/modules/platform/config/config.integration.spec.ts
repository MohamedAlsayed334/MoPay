import dataSource from '../../../database/data-source';
import { ConfigSetting } from './config-setting.entity';
import { TypeOrmConfigPort } from './typeorm-config.port';

const describeIfInfra = process.env.DATABASE_URL ? describe : describe.skip;

describeIfInfra('Config port', () => {
  const config = new TypeOrmConfigPort(dataSource);

  beforeAll(async () => {
    await dataSource.initialize();
    await dataSource.runMigrations();
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  afterEach(async () => {
    await dataSource.getRepository(ConfigSetting).clear();
  });

  it('returns the current value for an existing key', async () => {
    await dataSource.getRepository(ConfigSetting).save(
      dataSource.getRepository(ConfigSetting).create({
        key: 'daily_limit_basic',
        value: '5000',
        updatedBy: null,
      }),
    );

    await expect(config.get('daily_limit_basic')).resolves.toBe('5000');
  });

  it('sees an updated value on the next read, with no restart', async () => {
    const repo = dataSource.getRepository(ConfigSetting);
    await repo.save(
      repo.create({ key: 'daily_limit_basic', value: '5000', updatedBy: null }),
    );
    await expect(config.get('daily_limit_basic')).resolves.toBe('5000');

    const row = await repo.findOneByOrFail({ key: 'daily_limit_basic' });
    row.value = '6000';
    await repo.save(row);

    await expect(config.get('daily_limit_basic')).resolves.toBe('6000');
  });

  it('returns undefined for a missing key', async () => {
    await expect(config.get('no_such_key')).resolves.toBeUndefined();
  });
});
