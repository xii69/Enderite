-- CreateEnum
CREATE TYPE "DbKind" AS ENUM ('MARIADB', 'REDIS');
CREATE TYPE "DbHosting" AS ENUM ('MANAGED', 'EXTERNAL');
CREATE TYPE "DbStatus" AS ENUM ('CREATING', 'READY', 'FAILED');
CREATE TYPE "DbTaskKind" AS ENUM ('IMPORT_LIVE', 'IMPORT_FILE', 'BACKUP', 'RESTORE');
CREATE TYPE "DbTaskStatus" AS ENUM ('RUNNING', 'SUCCEEDED', 'FAILED');

-- CreateTable
CREATE TABLE "DbInstance" (
    "id" TEXT NOT NULL,
    "kind" "DbKind" NOT NULL,
    "hosting" "DbHosting" NOT NULL,
    "name" TEXT NOT NULL,
    "nodeId" TEXT,
    "networkId" TEXT,
    "image" TEXT,
    "host" TEXT,
    "port" INTEGER,
    "alias" TEXT,
    "adminUser" TEXT NOT NULL DEFAULT 'root',
    "adminPasswordEnc" TEXT NOT NULL,
    "memoryMb" INTEGER,
    "cpuPercent" INTEGER,
    "maxMemoryPolicy" TEXT,
    "appendOnly" BOOLEAN NOT NULL DEFAULT true,
    "desiredRunning" BOOLEAN NOT NULL DEFAULT false,
    "status" "DbStatus" NOT NULL DEFAULT 'CREATING',
    "daemonJobId" TEXT,
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DbInstance_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "DbAccount" (
    "id" TEXT NOT NULL,
    "instanceId" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "passwordEnc" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DbAccount_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "DbTask" (
    "id" TEXT NOT NULL,
    "instanceId" TEXT NOT NULL,
    "kind" "DbTaskKind" NOT NULL,
    "title" TEXT NOT NULL,
    "status" "DbTaskStatus" NOT NULL DEFAULT 'RUNNING',
    "progress" INTEGER NOT NULL DEFAULT 0,
    "log" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "error" TEXT,
    "adminId" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "DbTask_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "DbBackup" (
    "id" TEXT NOT NULL,
    "instanceId" TEXT NOT NULL,
    "databaseName" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "sizeBytes" BIGINT NOT NULL,
    "sha256" TEXT NOT NULL,
    "locked" BOOLEAN NOT NULL DEFAULT false,
    "source" TEXT NOT NULL DEFAULT 'manual',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DbBackup_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "DbSchedule" (
    "id" TEXT NOT NULL,
    "instanceId" TEXT NOT NULL,
    "databases" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "cron" TEXT NOT NULL,
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "retainCount" INTEGER NOT NULL DEFAULT 7,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "lastRunAt" TIMESTAMP(3),
    "nextRunAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DbSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DbInstance_kind_name_key" ON "DbInstance"("kind", "name");
CREATE UNIQUE INDEX "DbAccount_instanceId_username_key" ON "DbAccount"("instanceId", "username");
CREATE INDEX "DbTask_instanceId_startedAt_idx" ON "DbTask"("instanceId", "startedAt");
CREATE INDEX "DbBackup_instanceId_createdAt_idx" ON "DbBackup"("instanceId", "createdAt");
CREATE INDEX "DbSchedule_enabled_nextRunAt_idx" ON "DbSchedule"("enabled", "nextRunAt");

-- AddForeignKey
ALTER TABLE "DbInstance" ADD CONSTRAINT "DbInstance_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES "Node"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "DbInstance" ADD CONSTRAINT "DbInstance_networkId_fkey" FOREIGN KEY ("networkId") REFERENCES "DockerNetwork"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "DbAccount" ADD CONSTRAINT "DbAccount_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "DbInstance"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DbTask" ADD CONSTRAINT "DbTask_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "DbInstance"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DbBackup" ADD CONSTRAINT "DbBackup_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "DbInstance"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "DbSchedule" ADD CONSTRAINT "DbSchedule_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "DbInstance"("id") ON DELETE CASCADE ON UPDATE CASCADE;
