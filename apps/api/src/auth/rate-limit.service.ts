import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { RedisService } from '../redis/redis.service';

/** Counts every key, unless one of them is already full: then nothing is counted and that one's seconds left come back. */
const TAKE = `
for i, key in ipairs(KEYS) do
  if tonumber(redis.call('get', key) or '0') >= tonumber(ARGV[i + 1]) then return math.max(redis.call('ttl', key), 1) end
end
for _, key in ipairs(KEYS) do
  if redis.call('incr', key) == 1 or redis.call('ttl', key) < 0 then redis.call('expire', key, ARGV[1]) end
end
return 0`;
const RELEASE = `
for _, key in ipairs(KEYS) do
  if tonumber(redis.call('get', key) or '0') > 0 then redis.call('decr', key) end
end
return 0`;

export type Limit = [key: string, max: number];

/** Fixed-window counters in Redis. Fails closed: if Redis is down, auth endpoints return 503 rather than allow unlimited guessing. */
@Injectable()
export class RateLimitService {
  constructor(private readonly redis: RedisService) {}

  private async run(script: string, keys: string[], ...args: number[]): Promise<number> {
    try {
      return Number(await this.redis.client.eval(script, keys.length, ...keys.map((k) => `rl:${k}`), ...args));
    } catch {
      throw new HttpException('Rate limiter unavailable', HttpStatus.SERVICE_UNAVAILABLE);
    }
  }

  /**
   * Counts an attempt before it is checked, so that requests sent at the same moment cannot all get past the limit.
   * Throws 429 when one of the limits is reached. Call release() afterwards if the attempt should not count.
   */
  async take(limits: Limit[], windowSec: number): Promise<void> {
    const wait = await this.run(TAKE, limits.map(([k]) => k), windowSec, ...limits.map(([, max]) => max));
    if (wait) throw new HttpException(`Too many attempts. Try again in ${Math.ceil(wait / 60)} minute(s).`, HttpStatus.TOO_MANY_REQUESTS);
  }

  async release(keys: string[]): Promise<void> {
    await this.run(RELEASE, keys);
  }

  async reset(key: string): Promise<void> {
    await this.redis.client.del(`rl:${key}`);
  }
}
