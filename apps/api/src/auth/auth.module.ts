import { Global, Module } from '@nestjs/common';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { PasskeysController } from './passkeys.controller';
import { PasskeysService } from './passkeys.service';
import { ApiKeysService } from './api-keys.service';
import { RateLimitService } from './rate-limit.service';

@Global()
@Module({ providers: [AuthService, PasskeysService, RateLimitService, ApiKeysService], controllers: [AuthController, PasskeysController], exports: [AuthService, RateLimitService, ApiKeysService] })
export class AuthModule {}
