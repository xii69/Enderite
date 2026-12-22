import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Inject, Param, ParseUUIDPipe, Post, Req, Res } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsObject, IsString, Length } from 'class-validator';
import type { Response } from 'express';
import { AuthContext, AuthedRequest, CurrentAuth, Public, SESSION_COOKIE } from '../common/http';
import { ENV, Env } from '../config/env';
import { AuthService, ClientInfo } from './auth.service';
import { PasskeysService } from './passkeys.service';

export class PasskeyPasswordDto { @ApiProperty() @IsString() @Length(1, 200) password: string; }
export class PasskeyAnswerDto { @ApiProperty({ description: 'What the browser\'s WebAuthn call returned, as JSON' }) @IsObject() response: Record<string, unknown>; }
export class PasskeyAddDto extends PasskeyAnswerDto { @ApiProperty({ example: 'My phone' }) @IsString() @Length(1, 60) name: string; }

const client = (req: AuthedRequest): ClientInfo => ({ ip: req.ip ?? null, userAgent: req.headers['user-agent'] ?? null });

@ApiTags('auth')
@Controller('auth')
export class PasskeysController {
  constructor(private readonly passkeys: PasskeysService, private readonly auth: AuthService, @Inject(ENV) private readonly env: Env) {}

  private requireSession(a: AuthContext) {
    if (a.via !== 'session') throw new ForbiddenException('This action requires an interactive session, not an API token');
  }

  @Public() @Post('passkey/options') @HttpCode(200) @ApiOperation({ summary: 'Start signing in with a passkey: the options for navigator.credentials.get' })
  loginOptions(@Req() req: AuthedRequest) { return this.passkeys.loginOptions(client(req)); }

  @Public() @Post('passkey/login') @HttpCode(200) @ApiOperation({ summary: 'Sign in with a passkey. It counts as both factors, so no 2FA code follows.' })
  async login(@Body() dto: PasskeyAnswerDto, @Req() req: AuthedRequest, @Res({ passthrough: true }) res: Response) {
    const r = await this.passkeys.login(dto.response, client(req));
    res.cookie(SESSION_COOKIE, r.token, { httpOnly: true, sameSite: 'strict', secure: this.env.cookieSecure, path: '/', maxAge: this.env.sessionTtlHours * 3600_000 });
    return { mfaRequired: false, csrfToken: this.auth.csrfToken(r.row.csrfSecret), admin: { id: r.admin.id, username: r.admin.username, totpEnabled: r.admin.totpEnabled } };
  }

  @ApiCookieAuth() @Get('passkeys') @ApiOperation({ summary: 'Your passkeys, and whether they can be used at the address of this panel' })
  list(@CurrentAuth() a: AuthContext) { return this.passkeys.list(a.adminId); }

  @ApiCookieAuth() @Post('passkeys/options') @HttpCode(200) @ApiOperation({ summary: 'Start adding a passkey: the options for navigator.credentials.create. Needs your password.' })
  options(@Body() dto: PasskeyPasswordDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { this.requireSession(a); return this.passkeys.registerOptions(a.adminId, dto.password, client(req)); }

  @ApiCookieAuth() @Post('passkeys')
  add(@Body() dto: PasskeyAddDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { this.requireSession(a); return this.passkeys.register(a.adminId, dto.name, dto.response, client(req)); }

  @ApiCookieAuth() @Delete('passkeys/:id') @HttpCode(204)
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { this.requireSession(a); await this.passkeys.remove(a.adminId, id, client(req)); }
}
