import { Global, Inject, Logger, Module, OnApplicationShutdown } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { createClient, RedisClientType } from 'redis';

export const REDIS_CLIENT = Symbol('REDIS_CLIENT');

@Global()
@Module({
  imports: [ConfigModule],
  providers: [
    {
      provide: REDIS_CLIENT,
      inject: [ConfigService],
      useFactory: (config: ConfigService): RedisClientType => {
        const url = config.get<string>('REDIS_URL', 'redis://redis:6379');
        const client = createClient({ url });
        const logger = new Logger('RedisModule');
        client.on('error', (err) => {
          // Redis outages must not crash the app; publisher/consumers handle retries.
          logger.error(`Redis client error: ${err.message}`);
        });
        void client.connect().catch((err: Error) => {
          logger.error(`Redis initial connect failed: ${err.message}`);
        });
        return client as RedisClientType;
      },
    },
  ],
  exports: [REDIS_CLIENT],
})
export class RedisModule implements OnApplicationShutdown {
  constructor(@Inject(REDIS_CLIENT) private readonly client: RedisClientType) {}

  async onApplicationShutdown(): Promise<void> {
    if (this.client.isOpen) {
      await this.client.quit();
    }
  }
}
