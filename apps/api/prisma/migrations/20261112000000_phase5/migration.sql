-- Phase 5: backups (S3 key, local presence, job tracking), templates (JVM flags), per-server retention.
ALTER TABLE "Backup"
  ADD COLUMN "remoteKey" TEXT,
  ADD COLUMN "localPresent" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "daemonJobId" TEXT,
  ADD COLUMN "progress" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "saveOff" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "Template" ADD COLUMN "jvmFlags" TEXT[] DEFAULT ARRAY[]::TEXT[];

ALTER TABLE "Server"
  ADD COLUMN "backupRetainCount" INTEGER NOT NULL DEFAULT 10,
  ADD COLUMN "backupRetainDays" INTEGER NOT NULL DEFAULT 0;
