-- Which databases an administrator may use. Everyone keeps all of them until someone chooses otherwise.
ALTER TABLE "Admin" ADD COLUMN "allDatabases" BOOLEAN NOT NULL DEFAULT true;

CREATE TABLE "AdminDbAccess" (
    "adminId" TEXT NOT NULL,
    "instanceId" TEXT NOT NULL,
    CONSTRAINT "AdminDbAccess_pkey" PRIMARY KEY ("adminId","instanceId")
);

CREATE INDEX "AdminDbAccess_instanceId_idx" ON "AdminDbAccess"("instanceId");

ALTER TABLE "AdminDbAccess" ADD CONSTRAINT "AdminDbAccess_adminId_fkey" FOREIGN KEY ("adminId") REFERENCES "Admin"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AdminDbAccess" ADD CONSTRAINT "AdminDbAccess_instanceId_fkey" FOREIGN KEY ("instanceId") REFERENCES "DbInstance"("id") ON DELETE CASCADE ON UPDATE CASCADE;
