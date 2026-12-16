import { Inject, Injectable } from '@nestjs/common';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { ENV, Env } from '../config/env';

/** Secrets at rest: AES-256-GCM, format `v1:<iv b64>:<tag b64>:<ciphertext b64>`. */
@Injectable()
export class CryptoService {
  constructor(@Inject(ENV) private readonly env: Env) {}

  encrypt(plain: string): string {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', this.env.masterKey, iv);
    const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), ct.toString('base64')].join(':');
  }

  decrypt(payload: string): string {
    const [v, iv, tag, ct] = payload.split(':');
    if (v !== 'v1' || !iv || !tag || ct === undefined) throw new Error('Unsupported ciphertext format');
    const d = createDecipheriv('aes-256-gcm', this.env.masterKey, Buffer.from(iv, 'base64'));
    d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8');
  }

  sha256(input: string | Buffer): string {
    return createHash('sha256').update(input).digest('hex');
  }

  hmacHex(key: string | Buffer, data: string): string {
    return createHmac('sha256', key).update(data).digest('hex');
  }

  /** URL-safe random token. */
  token(bytes = 32): string {
    return randomBytes(bytes).toString('base64url');
  }

  safeEqual(a: string, b: string): boolean {
    const ab = Buffer.from(a);
    const bb = Buffer.from(b);
    return ab.length === bb.length && timingSafeEqual(ab, bb);
  }
}
