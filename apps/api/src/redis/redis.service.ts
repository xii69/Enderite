import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import Redis from 'ioredis';
import { ENV, Env } from '../config/env';

@Injectable()
export class RedisService implements OnModuleDestroy {
  readonly client: Redis;
  constructor(@Inject(ENV) env: Env) {
    this.client = new Redis(env.redisUrl, { maxRetriesPerRequest: 2, enableReadyCheck: true });
  }
  async onModuleDestroy() {
    await this.client.quit();
  }
}
