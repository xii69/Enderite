import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ENV, loadEnv } from './config/env';
import { CryptoService } from './common/crypto.service';
import { PrismaService } from './prisma/prisma.service';
import { RedisService } from './redis/redis.service';
import { AuthModule } from './auth/auth.module';
import { AuditModule } from './audit/audit.module';
import { AuthGuard } from './auth/auth.guard';
import { NodesService } from './nodes/nodes.service';
import { NodesController } from './nodes/nodes.controller';
import { StorageController } from './nodes/storage.controller';
import { StorageService } from './nodes/storage.service';
import { HealthController } from './health/health.controller';
import { SoftwareService } from './software/software.service';
import { SoftwareController } from './software/software.controller';
import { ServersService } from './servers/servers.service';
import { TransferService } from './servers/transfer.service';
import { CloneService } from './servers/clone.service';
import { ServerEventsService } from './servers/server-events';
import { PlayerWatchService } from './servers/player-watch.service';
import { LogShareService } from './servers/log-share.service';
import { ServersSyncService } from './servers/servers.sync';
import { ServersController } from './servers/servers.controller';
import { ServerToolsController } from './servers/tools.controller';
import { ServerToolsService } from './servers/tools.service';
import { PanelHealthService } from './health/panel-health.service';
import { IpPolicyController } from './access/ip-policy.controller';
import { AppearanceController } from './appearance/appearance.controller';
import { AppearanceService } from './appearance/appearance.service';
import { IpPolicyService } from './access/ip-policy.service';
import { SoftwareUpdateController } from './servers/software-update.controller';
import { SoftwareUpdateService } from './servers/software-update.service';
import { SftpController } from './servers/sftp.controller';
import { SftpService } from './servers/sftp.service';
import { FilesService } from './servers/files.service';
import { ShellService } from './servers/shell.service';
import { ServerMetricsService } from './servers/servers.metrics';
import { ConsoleGateway } from './servers/console.gateway';
import { NetworkingService } from './networking/networking.service';
import { NetworkingController } from './networking/networking.controller';
import { PluginsService } from './plugins/plugins.service';
import { NotificationsController } from './alerts/notifications.controller';
import { PluginProfilesService } from './plugins/profiles.service';
import { PluginProfilesController } from './plugins/profiles.controller';
import { PluginsController } from './plugins/plugins.controller';
import { ModpacksService } from './plugins/modpacks.service';
import { ModpacksController } from './plugins/modpacks.controller';
import { BackupsService } from './backups/backups.service';
import { BackupsController } from './backups/backups.controller';
import { TemplatesService } from './templates/templates.service';
import { TemplatesController } from './templates/templates.controller';
import { SchedulerService } from './scheduler/scheduler.service';
import { SchedulerController } from './scheduler/scheduler.controller';
import { UpdatesService } from './updates/updates.service';
import { UpdatesController } from './updates/updates.controller';
import { AccessService } from './access/access.service';
import { PermissionsGuard } from './access/permissions.guard';
import { AdminsService } from './access/admins.service';
import { RolesService } from './access/roles.service';
import { RolesController } from './access/roles.controller';
import { AdminsController } from './access/admins.controller';
import { AlertsService } from './alerts/alerts.service';
import { PushService } from './alerts/push.service';
import { AlertsController } from './alerts/alerts.controller';
import { JavaService } from './java/java.service';
import { JavaController } from './java/java.controller';
import { InstancesService } from './databases/instances.service';
import { SqlService } from './databases/sql.service';
import { DbTasksService } from './databases/tasks.service';
import { DatabasesController } from './databases/databases.controller';
import { RedisDataService } from './databases/redis/redis.service';
import { RedisController } from './databases/redis/redis.controller';

@Global()
@Module({
  providers: [{ provide: ENV, useFactory: () => loadEnv() }, CryptoService, PrismaService, RedisService, NodesService, SoftwareService, ServerEventsService, ServersService, PlayerWatchService, LogShareService, RolesService, ServerToolsService, SoftwareUpdateService, SftpService, IpPolicyService, AppearanceService, PanelHealthService, TransferService, CloneService, ServersSyncService, FilesService, ShellService, ServerMetricsService, ConsoleGateway, NetworkingService, PluginsService, PluginProfilesService, ModpacksService, BackupsService, TemplatesService, SchedulerService, UpdatesService, AccessService, AdminsService, AlertsService, PushService, JavaService, InstancesService, SqlService, DbTasksService, RedisDataService, StorageService],
  exports: [ENV, CryptoService, PrismaService, RedisService, NodesService, SoftwareService, ServerEventsService, ServersService, PlayerWatchService, LogShareService, RolesService, ServerToolsService, SoftwareUpdateService, SftpService, IpPolicyService, AppearanceService, PanelHealthService, TransferService, CloneService, ServersSyncService, FilesService, ShellService, ServerMetricsService, ConsoleGateway, NetworkingService, PluginsService, PluginProfilesService, ModpacksService, BackupsService, TemplatesService, SchedulerService, UpdatesService, AccessService, AdminsService, AlertsService, PushService, JavaService, InstancesService, SqlService, DbTasksService, RedisDataService, StorageService],
})
class CoreModule {}

@Module({
  imports: [CoreModule, AuthModule, AuditModule],
  controllers: [NodesController, StorageController, HealthController, SoftwareController, ServersController, ServerToolsController, SoftwareUpdateController, SftpController, IpPolicyController, AppearanceController, NetworkingController, PluginsController, PluginProfilesController, NotificationsController, ModpacksController, BackupsController, TemplatesController, SchedulerController, UpdatesController, AdminsController, RolesController, AlertsController, JavaController, DatabasesController, RedisController],
  providers: [{ provide: APP_GUARD, useClass: AuthGuard }, { provide: APP_GUARD, useClass: PermissionsGuard }],
})
export class AppModule {}
