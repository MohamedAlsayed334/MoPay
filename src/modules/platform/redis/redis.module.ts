import { Global, Inject, Logger, Module, OnApplicationShutdown } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { createClient, RedisClientType } from 'redis';
import { EVENT_STREAM_PORT, REDIS_CLIENT } from './event-stream.port';
import { RedisEventStreamAdapter } from './redis-event-stream.adapter';

export { EVENT_STREAM_PORT, REDIS_CLIENT };

@Global()
@Module({
  imports: [ConfigModule],
  providers: [
    {
      provide: REDIS_CLIENT,
      inject: [ConfigService],
      useFactory: (config: ConfigService): RedisClientType => {
        const configuredUrl = config.get<string>('REDIS_URL');
        const url = configuredUrl ?? 'redis://redis:6379';
        const client = createClient({ url });
        const logger = new Logger('RedisModule');
        client.on('error', (err) => {
          // Redis outages must not crash the app; publisher/consumers handle retries.
          logger.error(`Redis client error: ${err.message}`);
        });
        const isTestWithoutRedis =
          config.get<string>('NODE_ENV') === 'test' && !configuredUrl;
        if (!isTestWithoutRedis) {
          void client.connect().catch((err: Error) => {
            logger.error(`Redis initial connect failed: ${err.message}`);
          });
        }
        return client as RedisClientType;
      },
    },
    RedisEventStreamAdapter,
    {
      provide: EVENT_STREAM_PORT,
      useExisting: RedisEventStreamAdapter,
    },
  ],
  exports: [REDIS_CLIENT, EVENT_STREAM_PORT],
})
export class RedisModule implements OnApplicationShutdown {
  constructor(@Inject(REDIS_CLIENT) private readonly client: RedisClientType) {}

  async onApplicationShutdown(): Promise<void> {
    if (this.client.isReady) {
      await this.client.quit();
    } else if (this.client.isOpen) {
      this.client.destroy();
    }
  }
}
