import { Client } from 'pg';
import { createClient } from 'redis';

const databaseUrl = process.env.DATABASE_URL;
const redisUrl = process.env.REDIS_URL;

const describeIfInfra = databaseUrl && redisUrl ? describe : describe.skip;

describeIfInfra('Phase 2 skeleton infrastructure', () => {
  it('connects to Postgres', async () => {
    const client = new Client({ connectionString: databaseUrl });
    await client.connect();
    const result = await client.query<{ one: number }>('SELECT 1 as one');
    await client.end();

    expect(result.rows[0].one).toBe(1);
  });

  it('connects to Redis', async () => {
    const client = createClient({ url: redisUrl });
    await client.connect();
    const pong = await client.ping();
    await client.quit();

    expect(pong).toBe('PONG');
  });
});
