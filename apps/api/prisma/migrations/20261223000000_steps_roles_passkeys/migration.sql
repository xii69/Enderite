-- Schedules with several steps, started by the clock or by something that happens on the server.
-- The defaults keep every existing schedule exactly as it was: one step, started by its cron expression.
ALTER TYPE "TaskAction" ADD VALUE IF NOT EXISTS 'SEQUENCE';
ALTER TABLE "ScheduledTask" ADD COLUMN "trigger" TEXT NOT NULL DEFAULT 'SCHEDULE';
ALTER TABLE "ScheduledTask" ADD COLUMN "steps" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "ScheduledTask" ADD COLUMN "onlyWhenEmpty" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ScheduledTask" ADD COLUMN "emptyWaitMinutes" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "ScheduledTask" ADD COLUMN "cooldownSec" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "ScheduledTask" ADD COLUMN "lastStartedAt" TIMESTAMP(3);
ALTER TABLE "ScheduledTask" ADD COLUMN "runningSince" TIMESTAMP(3);
CREATE INDEX "ScheduledTask_serverId_trigger_idx" ON "ScheduledTask"("serverId", "trigger");

-- Roles: a named set of permissions. What a member may do stays on the administrator, so nothing changes for existing accounts.
CREATE TABLE "Role" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "permissions" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Role_pkey" PRIMARY KEY ("id")
);
-- "Moderator" and "moderator" are the same role
CREATE UNIQUE INDEX "Role_name_key" ON "Role"(LOWER("name"));
ALTER TABLE "Admin" ADD COLUMN "roleId" TEXT;
ALTER TABLE "Admin" ADD CONSTRAINT "Admin_roleId_fkey" FOREIGN KEY ("roleId") REFERENCES "Role"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "Admin_roleId_idx" ON "Admin"("roleId");

-- Passkeys: the public half only; the private half never leaves the person's device.
CREATE TABLE "Passkey" (
    "id" TEXT NOT NULL,
    "adminId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "credentialId" TEXT NOT NULL,
    "publicKey" BYTEA NOT NULL,
    "counter" BIGINT NOT NULL DEFAULT 0,
    "transports" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "rpId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3),
    CONSTRAINT "Passkey_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Passkey_credentialId_key" ON "Passkey"("credentialId");
CREATE INDEX "Passkey_adminId_idx" ON "Passkey"("adminId");
ALTER TABLE "Passkey" ADD CONSTRAINT "Passkey_adminId_fkey" FOREIGN KEY ("adminId") REFERENCES "Admin"("id") ON DELETE CASCADE ON UPDATE CASCADE;
