import { Global, Module } from '@nestjs/common';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { ApiKeysService } from './api-keys.service';
import { RateLimitService } from './rate-limit.service';

@Global()
@Module({ providers: [AuthService, RateLimitService, ApiKeysService], controllers: [AuthController], exports: [AuthService, RateLimitService, ApiKeysService] })
export class AuthModule {}
