import { Body, Controller, Delete, ForbiddenException, Get, HttpCode, Param, ParseUUIDPipe, Post, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { Inject } from '@nestjs/common';
import { AuthService, ClientInfo } from './auth.service';
import { ChangePasswordDto, CreateTokenDto, DisableTotpDto, LoginDto, PasswordDto, TotpCodeDto, TotpLoginDto } from './auth.dto';
import { AllowPartialMfa, AuthedRequest, CurrentAuth, AuthContext, Public, SESSION_COOKIE } from '../common/http';
import { PrismaService } from '../prisma/prisma.service';
import { AccessService } from '../access/access.service';
import { AppearanceService } from '../appearance/appearance.service';
import { ENV, Env } from '../config/env';

const client = (req: AuthedRequest): ClientInfo => ({ ip: req.ip ?? null, userAgent: req.headers['user-agent'] ?? null });

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly prisma: PrismaService,
    private readonly appearance: AppearanceService,
    private readonly access: AccessService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  private requireSession(a: AuthContext) {
    if (a.via !== 'session') throw new ForbiddenException('This action requires an interactive session, not an API token');
  }

  @Public() @Post('login') @HttpCode(200)
  @ApiOperation({ summary: 'Password login. If 2FA is enabled the response has mfaRequired=true and /auth/login/totp must follow.' })
  async login(@Body() dto: LoginDto, @Req() req: AuthedRequest, @Res({ passthrough: true }) res: Response) {
    const r = await this.auth.login(dto.username, dto.password, client(req));
    res.cookie(SESSION_COOKIE, r.token, {
      httpOnly: true, sameSite: 'strict', secure: this.env.cookieSecure, path: '/', maxAge: this.env.sessionTtlHours * 3600_000,
    });
    return {
      mfaRequired: r.mfaRequired,
      csrfToken: this.auth.csrfToken(r.session.csrfSecret),
      admin: { id: r.admin.id, username: r.admin.username, totpEnabled: r.admin.totpEnabled },
    };
  }

  @AllowPartialMfa() @ApiCookieAuth() @Post('login/totp') @HttpCode(200)
  async loginTotp(@Body() dto: TotpLoginDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) {
    this.requireSession(a);
    await this.auth.completeTotp(a.sessionId!, a.adminId, dto, client(req));
    return { ok: true };
  }

  @AllowPartialMfa() @ApiCookieAuth() @Post('logout') @HttpCode(204)
  async logout(@CurrentAuth() a: AuthContext, @Req() req: AuthedRequest, @Res({ passthrough: true }) res: Response) {
    this.requireSession(a);
    await this.auth.logout(a.sessionId!, a.adminId, client(req));
    res.clearCookie(SESSION_COOKIE, { path: '/' });
  }

  @AllowPartialMfa() @ApiCookieAuth() @ApiBearerAuth() @Get('me')
  async me(@CurrentAuth() a: AuthContext) {
    const admin = await this.prisma.admin.findUniqueOrThrow({ where: { id: a.adminId } });
    let csrfToken: string | undefined;
    if (a.via === 'session') {
      const s = await this.prisma.session.findUniqueOrThrow({ where: { id: a.sessionId! } });
      csrfToken = this.auth.csrfToken(s.csrfSecret);
    }
    const acc = await this.access.load(admin.id, a.key ?? null);
    return { id: admin.id, username: admin.username, totpEnabled: admin.totpEnabled, mfaVerified: a.mfaVerified, via: a.via, csrfToken, isOwner: acc?.isOwner ?? false, permissions: [...(acc?.permissions ?? [])], serverPermissions: Object.fromEntries([...(acc?.serverPermissions ?? [])].map(([id, p]) => [id, [...p]])), allServers: acc?.allServers ?? false, allDatabases: acc?.allDatabases ?? false,
      ...(a.key ? { apiKey: { id: a.key.id, name: a.key.name, readOnly: a.key.readOnly, serverIds: a.key.serverIds && [...a.key.serverIds] } } : {}), preferences: await this.appearance.mine(admin.id) };
  }

  @ApiCookieAuth() @Post('password') @HttpCode(204)
  async password(@Body() dto: ChangePasswordDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) {
    this.requireSession(a);
    await this.auth.changePassword(a.adminId, dto.currentPassword, dto.newPassword, a.sessionId, client(req), dto);
  }

  @ApiCookieAuth() @Post('2fa/setup')
  totpSetup(@Body() dto: PasswordDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) {
    this.requireSession(a);
    return this.auth.totpSetup(a.adminId, dto.password, client(req));
  }

  @ApiCookieAuth() @Post('2fa/enable') @HttpCode(200)
  totpEnable(@Body() dto: TotpCodeDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) {
    this.requireSession(a);
    return this.auth.totpEnable(a.adminId, dto.code, client(req));
  }

  @ApiCookieAuth() @Post('2fa/disable') @HttpCode(204)
  async totpDisable(@Body() dto: DisableTotpDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) {
    this.requireSession(a);
    await this.auth.totpDisable(a.adminId, dto.password, dto.code, client(req));
  }

  @ApiCookieAuth() @ApiBearerAuth() @Get('sessions')
  sessions(@CurrentAuth() a: AuthContext) {
    return this.auth.listSessions(a.adminId, a.sessionId);
  }

  @ApiCookieAuth() @ApiBearerAuth() @Get('login-history') @ApiOperation({ summary: 'The last 50 sign-in attempts on your account' })
  loginHistory(@CurrentAuth() a: AuthContext) { return this.auth.loginHistory(a.adminId); }

  @ApiCookieAuth() @Delete('sessions') @ApiOperation({ summary: 'Sign out every browser except this one' })
  revokeOthers(@CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) {
    this.requireSession(a);
    return this.auth.revokeOtherSessions(a.adminId, a.sessionId, client(req));
  }

  @ApiCookieAuth() @Delete('sessions/:id') @HttpCode(204)
  async revokeSession(@Param('id', ParseUUIDPipe) id: string, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) {
    this.requireSession(a);
    await this.auth.revokeSession(a.adminId, id, client(req));
  }

  @ApiCookieAuth() @ApiBearerAuth() @Get('tokens')
  tokens(@CurrentAuth() a: AuthContext) {
    return this.auth.listTokens(a.adminId);
  }

  @ApiCookieAuth() @Post('tokens') @ApiOperation({ summary: 'Create an API key (panel session only). The key itself is only in this answer. Without limits it may do everything you may, except change administrators.' })
  createToken(@Body() dto: CreateTokenDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) {
    this.requireSession(a);
    return this.auth.createToken(a.adminId, dto, client(req));
  }

  @ApiCookieAuth() @Delete('tokens/:id') @HttpCode(204)
  async revokeToken(@Param('id', ParseUUIDPipe) id: string, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) {
    this.requireSession(a);
    await this.auth.revokeToken(a.adminId, id, client(req));
  }
}
