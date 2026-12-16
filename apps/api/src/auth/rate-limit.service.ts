import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { RedisService } from '../redis/redis.service';

/** Fixed-window counters in Redis. Fails closed: if Redis is down, auth endpoints return 503 rather than allow unlimited guessing. */
@Injectable()
export class RateLimitService {
  constructor(private readonly redis: RedisService) {}

  async count(key: string): Promise<number> {
    try {
      return Number((await this.redis.client.get(`rl:${key}`)) ?? 0);
    } catch {
      throw new HttpException('Rate limiter unavailable', HttpStatus.SERVICE_UNAVAILABLE);
    }
  }

  async hit(key: string, windowSec: number): Promise<number> {
    try {
      const k = `rl:${key}`;
      const n = await this.redis.client.incr(k);
      if (n === 1) await this.redis.client.expire(k, windowSec);
      return n;
    } catch {
      throw new HttpException('Rate limiter unavailable', HttpStatus.SERVICE_UNAVAILABLE);
    }
  }

  async reset(key: string): Promise<void> {
    await this.redis.client.del(`rl:${key}`);
  }

  async ttl(key: string): Promise<number> {
    return Math.max(0, await this.redis.client.ttl(`rl:${key}`));
  }

  /** Throws 429 (with Retry-After info in the message) if `key` has reached `max`. */
  async assertBelow(key: string, max: number): Promise<void> {
    if ((await this.count(key)) >= max) {
      const t = await this.ttl(key);
      throw new HttpException(`Too many attempts. Try again in ${Math.ceil(t / 60) || 1} minute(s).`, HttpStatus.TOO_MANY_REQUESTS);
    }
  }
}
