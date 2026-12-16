import type { Response } from 'express';
import { Body, Controller, Delete, Get, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Query, Req, Res, Headers, DefaultValuePipe } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { NotFoundException } from '@nestjs/common';
import { NodesService } from './nodes.service';
import { CreateEnrollmentDto, CreateNodeDto, EnrollDto, UpdateNodeDto } from './nodes.dto';
import { readInstallScript } from './node-files';
import { AuthContext, AuthedRequest, CurrentAuth, Public } from '../common/http';

@ApiTags('nodes') @ApiCookieAuth() @ApiBearerAuth()
@Controller('nodes')
export class NodesController {
  constructor(private readonly nodes: NodesService) {}

  @Get() list() { return this.nodes.list(); }

  @Post() create(@Body() dto: CreateNodeDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) {
    return this.nodes.create(dto, a.adminId, req.ip ?? null);
  }

  @Get(':id') async get(@Param('id', ParseUUIDPipe) id: string) { return (await this.nodes.withUsage([await this.nodes.get(id)]))[0]; }

  @Patch(':id') update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateNodeDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) {
    return this.nodes.update(id, dto, a.adminId, req.ip ?? null);
  }

  @Delete(':id') @HttpCode(204)
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) {
    await this.nodes.remove(id, a.adminId, req.ip ?? null);
  }

  @Post(':id/rotate-secret') @HttpCode(200) @ApiOperation({ summary: 'Two-phase rotation: the daemon is told to switch to a new secret; the panel only adopts it once the daemon has. If the answer is lost, the outcome is resolved by the health poller.' })
  rotate(@Param('id', ParseUUIDPipe) id: string, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) {
    return this.nodes.rotateSecret(id, a.adminId, req.ip ?? null);
  }

  @Post(':id/rotate-secret/manual') @HttpCode(200) @ApiOperation({ summary: 'For daemons that cannot rotate by themselves: the secret changes here at once and is shown once, to be copied into daemon.json.' })
  rotateManual(@Param('id', ParseUUIDPipe) id: string, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) {
    return this.nodes.rotateSecretManual(id, a.adminId, req.ip ?? null);
  }

  @Post('enrollments') @ApiOperation({ summary: 'Create a one-hour, single-use token for `enderite-daemon enroll` on a remote machine. Shown once.' })
  enrollment(@Body() dto: CreateEnrollmentDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.nodes.createEnrollment(dto, a.adminId, req.ip ?? null); }

  @Public() @Post('enroll') @HttpCode(200) @ApiOperation({ summary: 'Used by `enderite-daemon enroll`; authenticated by the one-time token, not a session.' })
  enroll(@Body() dto: EnrollDto, @Req() req: AuthedRequest) { return this.nodes.enroll(dto, req.ip ?? null); }

  @Public() @Get('enroll/install-node.sh') @ApiOperation({ summary: 'The installer for a machine that only runs the daemon (no panel). Public: it contains no secrets.' })
  async installScript(@Res() res: Response) {
    res.type('text/x-shellscript').set({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).send(await readInstallScript().catch(() => { throw new NotFoundException('This panel cannot find its installer script.'); }));
  }

  @Public() @Get('enroll/files') @ApiOperation({ summary: 'Daemon binary and unit files for a new node, for a holder of a valid enrolment token (header X-Enderite-Token). The token is not consumed.' })
  async nodeFiles(@Query('file') file: string, @Query('arch') arch: string, @Headers('x-enderite-token') token: string, @Req() req: AuthedRequest, @Res() res: Response) {
    const f = await this.nodes.nodeFile(token, file, arch, req.ip ?? null);
    res.status(200).set({ 'Content-Type': 'application/octet-stream', 'X-Enderite-Sha256': f.sha256, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }).send(f.data);
  }

  /** Live system information straight from the daemon. */
  @Get(':id/system') system(@Param('id', ParseUUIDPipe) id: string) { return this.nodes.system(id); }

  @Get(':id/metrics')
  metrics(@Param('id', ParseUUIDPipe) id: string, @Query('minutes', new DefaultValuePipe(60), ParseIntPipe) minutes: number) {
    return this.nodes.history(id, Math.min(Math.max(minutes, 1), 7 * 24 * 60));
  }
}
