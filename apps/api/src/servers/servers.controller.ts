import { ForbiddenException, Body, Controller, Delete, Get, HttpCode, Param, ParseBoolPipe, ParseUUIDPipe, Patch, Post, Query, Req, DefaultValuePipe, BadRequestException } from '@nestjs/common';
import { ApiBearerAuth, ApiConsumes, ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { AuthContext, AuthedRequest, CurrentAuth } from '../common/http';
import { AccessService } from '../access/access.service';
import { forViewer, ServersService } from './servers.service';
import { CloneService } from './clone.service';
import { CreateServerDto, InstallDto, PowerDto, ServerListQuery, CloneServerDto, QuickCommandsDto, ServerOrderDto, ServerViewsDto, TransferDto, UpdateServerDto } from './servers.dto';
import { TransferService } from './transfer.service';
import { ArchiveDto, CommandDto, ExtractDto, GrepQuery, LogFileQuery, LogShareDto, LogTailQuery, ReadFileQuery, RestoreCopyDto, ImportNameDto, MetricsQuery, MkdirDto, MoveCopyDto, PathQuery, PathsDto, RenameDto, SearchQuery, ShellDto, WriteFileDto } from './files.dto';
import { FilesService } from './files.service';
import { LogShareService } from './log-share.service';
import { ShellService } from './shell.service';
import { ServerMetricsService } from './servers.metrics';
import { BackupsService } from '../backups/backups.service';
import type { Response } from 'express';
import { Put, Res } from '@nestjs/common';

@ApiTags('servers') @ApiCookieAuth() @ApiBearerAuth()
@Controller('servers')
export class ServersController {
  constructor(private readonly clones: CloneService, private readonly servers: ServersService, private readonly files: FilesService, private readonly metrics: ServerMetricsService, private readonly backups: BackupsService, private readonly access: AccessService, private readonly transfers: TransferService, private readonly shell: ShellService, private readonly logShare: LogShareService) {}

  /** What this caller may see of a server (see forViewer). */
  private view<T extends Parameters<typeof forViewer>[0] & { id: string }>(req: AuthedRequest, dto: T): T { return forViewer(dto, this.access.hasOn(req.access!, dto.id, ['servers.settings'])); }

  @Get() async list(@Query() q: ServerListQuery, @Req() req: AuthedRequest) {
    const r = await this.servers.list(q, await this.access.visibleServerIds(req.access!), req.access!.adminId);
    return { ...r, items: r.items.map((s) => this.view(req, s)) };
  }

  @Put('order') @ApiOperation({ summary: 'Save your own order of the server list (complete list of server ids, first = top). Other administrators keep their own order.' })
  async saveOrder(@Body() dto: ServerOrderDto, @Req() req: AuthedRequest) { return this.servers.saveOrder(req.access!.adminId, dto.ids, await this.access.visibleServerIds(req.access!)); }

  @Get('preferences') @ApiOperation({ summary: 'Your pinned servers and saved views of the server list.' })
  async preferences(@Req() req: AuthedRequest) { return this.servers.preferences(req.access!.adminId, await this.access.visibleServerIds(req.access!)); }

  @Put('views') @ApiOperation({ summary: 'Replace your saved views of the server list (at most 20; the complete list).' })
  saveViews(@Body() dto: ServerViewsDto, @Req() req: AuthedRequest) { return this.servers.saveViews(req.access!.adminId, dto.views); }

  @Put('quick-commands') @ApiOperation({ summary: 'Replace your saved console commands (at most 20; the complete list). They show in every server\'s console.' })
  saveQuick(@Body() dto: QuickCommandsDto, @Req() req: AuthedRequest) { return this.servers.saveQuick(req.access!.adminId, dto.commands); }

  @Get('trends') @ApiOperation({ summary: 'CPU and memory (percent of the limit) of the last 30 minutes for each server you can see.' })
  async trends(@Req() req: AuthedRequest) { return this.servers.trends(await this.access.visibleServerIds(req.access!)); }

  @Get('players-online') @ApiOperation({ summary: 'Players online now (from the Minecraft status ping) for running servers whose port the panel can reach. Servers it cannot ask have no entry.' })
  async playersOnline(@Req() req: AuthedRequest) { return this.servers.playersOnline(await this.access.visibleServerIds(req.access!)); }

  @Put('favorites/:id') @ApiOperation({ summary: 'Pin a server to the top of your list.' })
  async pin(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthedRequest) { await this.servers.getFull(id); return this.servers.setFavorite(req.access!.adminId, id, true); }

  @Delete('favorites/:id') @ApiOperation({ summary: 'Unpin a server.' })
  unpin(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthedRequest) { return this.servers.setFavorite(req.access!.adminId, id, false); }

  @Get(':id/clone') @ApiOperation({ summary: 'A free name for a copy of this server.' })
  cloneName(@Param('id', ParseUUIDPipe) id: string) { return this.clones.defaultName(id); }

  @Post(':id/clone') @ApiOperation({ summary: 'Create a new server with the settings of this one. Files (worlds, plugins, configs) are not copied.' })
  async clone(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CloneServerDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) {
    // the copy takes the start-up settings along and gets the account's permissions, which must not reveal what is hidden here
    if (this.access.has(req.access!, ['servers.settings']) && !this.access.hasOn(req.access!, id, ['servers.settings'])) throw new ForbiddenException('You may not see the settings of this server, so you cannot clone it');
    return this.view(req, await this.clones.clone(id, dto, a.adminId, req.ip ?? null)); }

  @Post() @ApiOperation({ summary: 'Create a server (wizard). Installation starts immediately and runs in the background.' })
  async create(@Body() dto: CreateServerDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.view(req, await this.servers.create(dto, a.adminId, req.ip ?? null)); }

  @Get(':id') @ApiOperation({ summary: 'One server. Environment variables, JVM flags, program arguments and the start command are only filled in for callers with servers.settings (otherwise startSettingsHidden is true).' })
  async get(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthedRequest) { return this.view(req, await this.servers.get(id)); }

  @Patch(':id') update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateServerDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) {
    return this.servers.update(id, dto, a.adminId, req.ip ?? null);
  }

  @Delete(':id') @HttpCode(204)
  @ApiOperation({ summary: 'Delete a stopped server. deleteData=true also erases its files; it must be given explicitly.' })
  async remove(@Param('id', ParseUUIDPipe) id: string, @Query('deleteData', new DefaultValuePipe(false), ParseBoolPipe) deleteData: boolean, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) {
    await this.servers.remove(id, deleteData, a.adminId, req.ip ?? null);
  }

  @Post(':id/power') @HttpCode(202) @ApiOperation({ summary: 'Start/stop/restart/kill. Returns immediately; poll the server for the resulting state.' })
  power(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PowerDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) {
    // killing loses unsaved data, so it is a permission of its own
    if (!this.access.hasOn(req.access!, id, [dto.action === 'kill' ? 'servers.kill' : 'servers.power'])) throw new ForbiddenException('You do not have permission to do that on this server');
    return this.servers.power(id, dto.action, a.adminId, req.ip ?? null);
  }

  @Post(':id/transfer') @HttpCode(202) @ApiOperation({ summary: 'Move a stopped server to another node (archive, copy, unpack, switch). Returns immediately; poll GET :id/transfer.' })
  transfer(@Param('id', ParseUUIDPipe) id: string, @Body() dto: TransferDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.transfers.start(id, dto, a.adminId, req.ip ?? null); }

  @Get(':id/transfer') @ApiOperation({ summary: 'Progress of the last move of this server (kept in memory until the API restarts).' })
  transferStatus(@Param('id', ParseUUIDPipe) id: string) { return this.transfers.get(id); }

  @Post(':id/install') @HttpCode(202) @ApiOperation({ summary: 'Reinstall the current software, or update to another version/build.' })
  async install(@Param('id', ParseUUIDPipe) id: string, @Body() dto: InstallDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) {
    if (dto.action === 'update' && dto.backupFirst) await this.backups.createAndWait(id, { name: 'before-update' }, a.adminId, req.ip ?? null, 'pre-update');
    return this.servers.install(id, dto, a.adminId, req.ip ?? null);
  }

  @Post(':id/install/upload') @ApiConsumes('application/octet-stream')
  @ApiOperation({ summary: 'Upload a server JAR (raw body, Content-Length required, max 512 MiB). Stored unverified.' })
  upload(@Param('id', ParseUUIDPipe) id: string, @Query('name') name: string, @CurrentAuth() a: AuthContext, @Req() req: Request & AuthedRequest) {
    if (!name) throw new BadRequestException('The name of the jar file is missing (the name parameter)');
    return this.servers.upload(id, req, name, a.adminId, req.ip ?? null);
  }

  @Get(':id/installations') installations(@Param('id', ParseUUIDPipe) id: string) { return this.servers.installations(id); }
  @Get(':id/activity') activity(@Param('id', ParseUUIDPipe) id: string) { return this.servers.activity(id); }

  @Get(':id/timeline') @ApiOperation({ summary: 'Starts, stops, crashes and updates of this server with who did them and how long each run lasted' })
  timeline(@Param('id', ParseUUIDPipe) id: string, @Query('days') days?: string) {
    const n = Number(days ?? 30);
    if (!Number.isInteger(n) || n < 1 || n > 365) throw new BadRequestException('days must be a whole number from 1 to 365');
    return this.servers.timeline(id, n);
  }
  @Get(':id/diagnostics') diagnostics(@Param('id', ParseUUIDPipe) id: string) { return this.servers.diagnostics(id); }
  @Get(':id/crashes') crashes(@Param('id', ParseUUIDPipe) id: string) { return this.servers.crashes(id); }

  // ── console ──
  @Post(':id/command') @HttpCode(200) @ApiOperation({ summary: 'Send one line to the running server console (also available over the console WebSocket).' })
  command(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CommandDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.servers.sendCommand(id, dto.command, a.adminId, req.ip ?? null, dto.waitMs); }

  // ── logs ──
  @Get(':id/logs') @ApiOperation({ summary: 'The newest console lines (also of a stopped server).' })
  logs(@Param('id', ParseUUIDPipe) id: string, @Query() q: LogTailQuery) { return this.servers.logTail(id, q.tail ?? 500); }
  @Post(':id/logs/share') @HttpCode(200) @ApiOperation({ summary: 'Put the newest console lines, or a log file, on mclo.gs and get the link. Anyone with the link can read it. Addresses, passwords and keys are taken out by pattern first.' })
  shareLog(@Param('id', ParseUUIDPipe) id: string, @Body() dto: LogShareDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.logShare.share(id, dto.file, a.adminId, req.ip ?? null); }
  @Get(':id/logs/files') @ApiOperation({ summary: 'The log files in the server\'s logs folder, newest first.' })
  logFiles(@Param('id', ParseUUIDPipe) id: string) { return this.files.logFiles(id); }
  @Get(':id/logs/files/:name') @ApiOperation({ summary: 'A part of a log file, by line numbers and/or time of day. Reads .gz files too (at most 64 MiB unpacked). nextLine is the fromLine that continues; incomplete says why the rest could not be read.' })
  logFile(@Param('id', ParseUUIDPipe) id: string, @Param('name') name: string, @Query() q: LogFileQuery) { return this.files.logFile(id, name, q); }

  // ── monitoring ──
  @Get(':id/metrics') @ApiOperation({ summary: 'Resource history of the container (CPU, memory, network rates, disk), downsampled.' })
  async metricsOf(@Param('id', ParseUUIDPipe) id: string, @Query() q: MetricsQuery) { await this.servers.getFull(id); return this.metrics.query(id, q.range ?? '1h'); }

  // ── files ──
  @Get(':id/files') @ApiOperation({ summary: 'List a directory inside the server data directory.' })
  listFiles(@Param('id', ParseUUIDPipe) id: string, @Query() q: PathQuery) { return this.files.list(id, q.path); }
  @Get(':id/files/content') @ApiOperation({ summary: 'Read a text file with its sha256 (max 2 MiB; binary files report binary=true without content). With offset or length: a part of a file of any size.' })
  readFile(@Param('id', ParseUUIDPipe) id: string, @Query() q: ReadFileQuery) { return q.offset === undefined && q.length === undefined ? this.files.read(id, q.path) : this.files.readPart(id, q.path, q.offset, q.length); }
  @Put(':id/files/content') @ApiOperation({ summary: 'Write a text file atomically. With expectedSha256 the answer is 409 when the file is no longer the version you read.' })
  writeFile(@Param('id', ParseUUIDPipe) id: string, @Query() q: PathQuery, @Body() dto: WriteFileDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.files.write(id, q.path, dto.content, a.adminId, req.ip ?? null, dto.expectedSha256); }
  @Post(':id/files/mkdir') @HttpCode(200)
  mkdir(@Param('id', ParseUUIDPipe) id: string, @Body() dto: MkdirDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.files.mkdir(id, dto.path, a.adminId, req.ip ?? null); }
  @Post(':id/files/rename') @HttpCode(200)
  rename(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RenameDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.files.rename(id, dto.from, dto.to, a.adminId, req.ip ?? null); }
  @Delete(':id/files') @ApiOperation({ summary: 'Delete a file or directory (recursively). A copy is kept first when it fits (see files/copies). The server directory itself cannot be deleted.' })
  deleteFile(@Param('id', ParseUUIDPipe) id: string, @Query() q: PathQuery, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.files.remove(id, q.path, a.adminId, req.ip ?? null); }
  @Post(':id/files/upload') @ApiConsumes('application/octet-stream') @ApiOperation({ summary: 'Upload a file (raw body, Content-Length required, max 1 GiB). ?path= includes the file name. A file it replaces is kept first (see files/copies).' })
  uploadFile(@Param('id', ParseUUIDPipe) id: string, @Query() q: PathQuery, @CurrentAuth() a: AuthContext, @Req() req: Request & AuthedRequest) { return this.files.upload(id, q.path, req, a.adminId, req.ip ?? null); }
  @Get(':id/files/search') @ApiOperation({ summary: 'Find files and folders by name below ?path= (default: the whole server). Bounded; "truncated" says when it stopped early.' })
  searchFiles(@Param('id', ParseUUIDPipe) id: string, @Query() q: SearchQuery) { return this.files.search(id, q.path, q.q); }
  @Get(':id/files/grep') @ApiOperation({ summary: 'Find a text inside the text files below ?path=. Bounded in time (10 s), matches and file size (5 MiB); "stopped" says which limit ended it. Packed files are not searched.' })
  grepFiles(@Param('id', ParseUUIDPipe) id: string, @Query() q: GrepQuery) { return this.files.grep(id, { ...q, ignoreCase: q.ignoreCase === 'true' }); }
  @Get(':id/files/copies') @ApiOperation({ summary: 'Copies kept before an upload, unpacking, deletion or restore replaced or removed files, newest first. At most 256 MiB per action and 1 GiB per server, for 14 days; the oldest go first.' })
  fileCopies(@Param('id', ParseUUIDPipe) id: string) { return this.files.copies(id); }
  @Get(':id/files/copies/:copyId') @ApiOperation({ summary: 'The files in one copy.' })
  fileCopy(@Param('id', ParseUUIDPipe) id: string, @Param('copyId', ParseUUIDPipe) copyId: string) { return this.files.copyDetail(id, copyId); }
  @Post(':id/files/copies/:copyId/restore') @HttpCode(200) @ApiOperation({ summary: 'Put the files of a copy back where they were (all, or only paths).' })
  restoreCopy(@Param('id', ParseUUIDPipe) id: string, @Param('copyId', ParseUUIDPipe) copyId: string, @Body() dto: RestoreCopyDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.files.restoreCopy(id, copyId, dto, a.adminId, req.ip ?? null); }
  @Delete(':id/files/copies/:copyId') @ApiOperation({ summary: 'Delete a kept copy.' })
  deleteCopy(@Param('id', ParseUUIDPipe) id: string, @Param('copyId', ParseUUIDPipe) copyId: string, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.files.deleteCopy(id, copyId, a.adminId, req.ip ?? null); }
  @Get(':id/files/versions') @ApiOperation({ summary: 'Earlier versions of a text file edited in the panel (newest first, at most 10).' })
  fileVersions(@Param('id', ParseUUIDPipe) id: string, @Query() q: PathQuery) { return this.files.versions(id, q.path); }
  @Get(':id/files/versions/:versionId') @ApiOperation({ summary: 'The text of one earlier version.' })
  fileVersion(@Param('id', ParseUUIDPipe) id: string, @Param('versionId', ParseUUIDPipe) versionId: string) { return this.files.version(id, versionId); }
  @Post(':id/files/delete') @HttpCode(200) @ApiOperation({ summary: 'Delete several files/folders. Items that fail are listed; the rest are deleted. One copy of them is kept first when it fits (see files/copies).' })
  deleteMany(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PathsDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.files.removeMany(id, dto.paths, a.adminId, req.ip ?? null); }
  @Post(':id/files/move') @HttpCode(200) @ApiOperation({ summary: 'Move several items into a folder.' })
  moveMany(@Param('id', ParseUUIDPipe) id: string, @Body() dto: MoveCopyDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.files.move(id, dto.paths, dto.dest, a.adminId, req.ip ?? null); }
  @Post(':id/files/copy') @HttpCode(202) @ApiOperation({ summary: 'Copy items into a folder (job). Names that exist become "name copy".' })
  copyMany(@Param('id', ParseUUIDPipe) id: string, @Body() dto: MoveCopyDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.files.copy(id, dto.paths, dto.dest, a.adminId, req.ip ?? null); }
  @Post(':id/files/zip') @HttpCode(202) @ApiOperation({ summary: 'Create a .zip of the items on the server (job).' })
  zipMany(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ArchiveDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.files.zip(id, dto.paths, dto.dest, a.adminId, req.ip ?? null); }
  @Post(':id/files/extract') @HttpCode(202) @ApiOperation({ summary: 'Unpack a .zip, .tar, .tar.gz or .tgz on the server (job). With overwrite, the files it replaces are kept first (see files/copies; the job result names the copy). Entries that would leave the folder, links and special files are skipped.' })
  extractArchive(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ExtractDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.files.extract(id, dto.path, dto.dest, dto.overwrite === true, a.adminId, req.ip ?? null, dto.strip === true); }
  @Post(':id/shell') @HttpCode(202) @ApiOperation({ summary: 'Java apps only: run one command in the server folder, in a throw-away sandbox container with the server\'s image and limits (works while the server is stopped; the command may use the network). Returns a job.' })
  shellStart(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ShellDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.shell.start(id, dto, a.adminId, req.ip ?? null); }
  @Get(':id/shell/jobs/:jobId') @ApiOperation({ summary: 'Output and result of a shell command.' })
  shellJob(@Param('id', ParseUUIDPipe) id: string, @Param('jobId') jobId: string) { return this.shell.job(id, jobId); }
  @Get(':id/import') @ApiOperation({ summary: 'Folders waiting in the node\'s import inbox, and where the inbox is.' })
  importList(@Param('id', ParseUUIDPipe) id: string) { return this.files.importList(id); }
  @Post(':id/import/inspect') @HttpCode(200) @ApiOperation({ summary: 'Describe an inbox folder: size, JARs, worlds, server.properties port and address.' })
  importInspect(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ImportNameDto) { return this.files.importInspect(id, dto.name); }
  @Post(':id/import') @HttpCode(202) @ApiOperation({ summary: 'Copy an inbox folder into the server (job). The server must be stopped; existing files are replaced.' })
  importStart(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ImportNameDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.files.importStart(id, dto.name, a.adminId, req.ip ?? null); }
  @Get(':id/import/jobs/:jobId') @ApiOperation({ summary: 'Progress of an import job.' })
  importJob(@Param('id', ParseUUIDPipe) id: string, @Param('jobId') jobId: string) { return this.files.jobStatus(id, jobId); }
  @Delete(':id/import/:name') @ApiOperation({ summary: 'Delete the inbox copy after a successful import.' })
  importDelete(@Param('id', ParseUUIDPipe) id: string, @Param('name') name: string, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.files.importDelete(id, name, a.adminId, req.ip ?? null); }
  @Get(':id/files/jobs/:jobId') @ApiOperation({ summary: 'Progress of a zip, extract or copy job.' })
  fileJob(@Param('id', ParseUUIDPipe) id: string, @Param('jobId') jobId: string) { return this.files.jobStatus(id, jobId); }
  @Get(':id/files/download-zip') @ApiOperation({ summary: 'Download several items as one zip (repeat ?path=).' })
  async downloadZip(@Param('id', ParseUUIDPipe) id: string, @Query('path') path: string | string[] | undefined, @Query('name') name: string | undefined, @Res() res: Response, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) {
    await this.files.downloadZip(id, path === undefined ? [] : Array.isArray(path) ? path : [path], name ?? 'download', res, a.adminId, req.ip ?? null);
  }
  @Get(':id/files/download') @ApiOperation({ summary: 'Download a file.' })
  async downloadFile(@Param('id', ParseUUIDPipe) id: string, @Query() q: PathQuery, @Res() res: Response, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { await this.files.download(id, q.path, res, a.adminId, req.ip ?? null); }
}
