import { Global, Module } from '@nestjs/common';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { RateLimitService } from './rate-limit.service';

@Global()
@Module({ providers: [AuthService, RateLimitService], controllers: [AuthController], exports: [AuthService, RateLimitService] })
export class AuthModule {}
