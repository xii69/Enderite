-- Limits of an API key. The defaults mean "no limit", so keys made before this keep working as they did.
ALTER TABLE "ApiToken" ADD COLUMN "allPermissions" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "ApiToken" ADD COLUMN "permissions" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "ApiToken" ADD COLUMN "allServers" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "ApiToken" ADD COLUMN "serverIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "ApiToken" ADD COLUMN "readOnly" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "ApiToken" ADD COLUMN "allowedIps" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
-- Which API key did it (NULL: a person in the panel, or Enderite itself). The name is kept as it was at that moment.
ALTER TABLE "AuditLog" ADD COLUMN "tokenId" TEXT;
ALTER TABLE "AuditLog" ADD COLUMN "tokenName" TEXT;
CREATE INDEX "AuditLog_tokenId_idx" ON "AuditLog"("tokenId");
-- Who last saved a schedule, so its runs can be checked against what they may do. NULL: saved before this existed.
-- No foreign key on purpose: after the administrator is deleted the id must stay, or their schedules would look like old ones.
ALTER TABLE "ScheduledTask" ADD COLUMN "savedById" TEXT;
ALTER TABLE "ScheduledTask" ADD COLUMN "savedByTokenId" TEXT;
