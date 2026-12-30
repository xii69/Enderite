-- Permissions became finer: what one permission allowed is now split over several. Whoever had it gets all of the parts, so
-- nobody gains or loses anything with this update. This covers administrators, roles and API keys with chosen permissions.
UPDATE "Admin" SET "permissions" = "permissions" || ARRAY['servers.console.command', 'servers.players'] WHERE 'servers.console' = ANY("permissions");
UPDATE "Admin" SET "permissions" = "permissions" || ARRAY['servers.files.edit', 'servers.files.delete', 'servers.sftp'] WHERE 'servers.files' = ANY("permissions");
UPDATE "Admin" SET "permissions" = "permissions" || ARRAY['servers.kill'] WHERE 'servers.power' = ANY("permissions");
UPDATE "Admin" SET "permissions" = "permissions" || ARRAY['servers.backups.restore', 'servers.backups.download', 'servers.backups.delete'] WHERE 'servers.backups' = ANY("permissions");
UPDATE "Admin" SET "permissions" = "permissions" || ARRAY['servers.plugins.manage'] WHERE 'servers.plugins' = ANY("permissions");
UPDATE "Admin" SET "permissions" = "permissions" || ARRAY['servers.schedules.edit'] WHERE 'servers.schedules' = ANY("permissions");
UPDATE "Admin" SET "permissions" = "permissions" || ARRAY['servers.software', 'servers.network'] WHERE 'servers.settings' = ANY("permissions");
UPDATE "Admin" SET "permissions" = "permissions" || ARRAY['databases.edit'] WHERE 'databases.query' = ANY("permissions");
UPDATE "Admin" SET "permissions" = "permissions" || ARRAY['redis.edit'] WHERE 'redis.query' = ANY("permissions");
UPDATE "Role" SET "permissions" = "permissions" || ARRAY['servers.console.command', 'servers.players'] WHERE 'servers.console' = ANY("permissions");
UPDATE "Role" SET "permissions" = "permissions" || ARRAY['servers.files.edit', 'servers.files.delete', 'servers.sftp'] WHERE 'servers.files' = ANY("permissions");
UPDATE "Role" SET "permissions" = "permissions" || ARRAY['servers.kill'] WHERE 'servers.power' = ANY("permissions");
UPDATE "Role" SET "permissions" = "permissions" || ARRAY['servers.backups.restore', 'servers.backups.download', 'servers.backups.delete'] WHERE 'servers.backups' = ANY("permissions");
UPDATE "Role" SET "permissions" = "permissions" || ARRAY['servers.plugins.manage'] WHERE 'servers.plugins' = ANY("permissions");
UPDATE "Role" SET "permissions" = "permissions" || ARRAY['servers.schedules.edit'] WHERE 'servers.schedules' = ANY("permissions");
UPDATE "Role" SET "permissions" = "permissions" || ARRAY['servers.software', 'servers.network'] WHERE 'servers.settings' = ANY("permissions");
UPDATE "Role" SET "permissions" = "permissions" || ARRAY['databases.edit'] WHERE 'databases.query' = ANY("permissions");
UPDATE "Role" SET "permissions" = "permissions" || ARRAY['redis.edit'] WHERE 'redis.query' = ANY("permissions");
UPDATE "ApiToken" SET "permissions" = "permissions" || ARRAY['servers.console.command', 'servers.players'] WHERE 'servers.console' = ANY("permissions");
UPDATE "ApiToken" SET "permissions" = "permissions" || ARRAY['servers.files.edit', 'servers.files.delete', 'servers.sftp'] WHERE 'servers.files' = ANY("permissions");
UPDATE "ApiToken" SET "permissions" = "permissions" || ARRAY['servers.kill'] WHERE 'servers.power' = ANY("permissions");
UPDATE "ApiToken" SET "permissions" = "permissions" || ARRAY['servers.backups.restore', 'servers.backups.download', 'servers.backups.delete'] WHERE 'servers.backups' = ANY("permissions");
UPDATE "ApiToken" SET "permissions" = "permissions" || ARRAY['servers.plugins.manage'] WHERE 'servers.plugins' = ANY("permissions");
UPDATE "ApiToken" SET "permissions" = "permissions" || ARRAY['servers.schedules.edit'] WHERE 'servers.schedules' = ANY("permissions");
UPDATE "ApiToken" SET "permissions" = "permissions" || ARRAY['servers.software', 'servers.network'] WHERE 'servers.settings' = ANY("permissions");
UPDATE "ApiToken" SET "permissions" = "permissions" || ARRAY['databases.edit'] WHERE 'databases.query' = ANY("permissions");
UPDATE "ApiToken" SET "permissions" = "permissions" || ARRAY['redis.edit'] WHERE 'redis.query' = ANY("permissions");

-- Different permissions for one server. Existing grants keep using the administrator's own.
ALTER TABLE "AdminServerAccess" ADD COLUMN "custom" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "AdminServerAccess" ADD COLUMN "permissions" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- Ready-made roles. Nobody is given one by this; they can be changed or deleted like any other. A role of the same name stays as it is.
INSERT INTO "Role" ("id", "name", "description", "permissions") VALUES (gen_random_uuid()::text, 'Viewer', 'See servers and read their console and logs', ARRAY['servers.view', 'servers.console']) ON CONFLICT DO NOTHING;
INSERT INTO "Role" ("id", "name", "description", "permissions") VALUES (gen_random_uuid()::text, 'Moderator', 'Console commands, whitelist and bans; no files and no power buttons', ARRAY['servers.view', 'servers.console', 'servers.console.command', 'servers.players']) ON CONFLICT DO NOTHING;
INSERT INTO "Role" ("id", "name", "description", "permissions") VALUES (gen_random_uuid()::text, 'Operator', 'Run servers day to day: console, start and stop, new backups; no files', ARRAY['servers.view', 'servers.console', 'servers.console.command', 'servers.players', 'servers.power', 'servers.backups', 'servers.schedules']) ON CONFLICT DO NOTHING;
INSERT INTO "Role" ("id", "name", "description", "permissions") VALUES (gen_random_uuid()::text, 'Developer', 'Console, power, files, SFTP, plugins and schedules', ARRAY['servers.view', 'servers.console', 'servers.console.command', 'servers.players', 'servers.power', 'servers.backups', 'servers.schedules', 'servers.files', 'servers.files.edit', 'servers.files.delete', 'servers.sftp', 'servers.plugins', 'servers.plugins.manage', 'servers.schedules.edit']) ON CONFLICT DO NOTHING;
INSERT INTO "Role" ("id", "name", "description", "permissions") VALUES (gen_random_uuid()::text, 'Server manager', 'Everything on a server, including settings, backups and deleting it', ARRAY['servers.view', 'servers.delete', 'servers.transfer', 'servers.console', 'servers.console.command', 'servers.players', 'servers.power', 'servers.kill', 'servers.files', 'servers.files.edit', 'servers.files.delete', 'servers.sftp', 'servers.import', 'servers.shell', 'servers.backups', 'servers.backups.restore', 'servers.backups.download', 'servers.backups.delete', 'servers.plugins', 'servers.plugins.manage', 'servers.schedules', 'servers.schedules.edit', 'servers.settings', 'servers.software', 'servers.network']) ON CONFLICT DO NOTHING;
INSERT INTO "Role" ("id", "name", "description", "permissions") VALUES (gen_random_uuid()::text, 'Database editor', 'Browse and change MariaDB data and Redis keys', ARRAY['databases.query', 'databases.edit', 'redis.query', 'redis.edit']) ON CONFLICT DO NOTHING;
