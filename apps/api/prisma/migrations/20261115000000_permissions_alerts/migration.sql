-- AlterTable
ALTER TABLE "Admin" ADD COLUMN     "isOwner" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "permissions" TEXT[],
ADD COLUMN     "allServers" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "disabled" BOOLEAN NOT NULL DEFAULT false;

-- Every administrator that exists before this migration had full power: they become owners.
UPDATE "Admin" SET "isOwner" = true;

-- AlterTable
ALTER TABLE "InstalledPlugin" ADD COLUMN     "isDependency" BOOLEAN NOT NULL DEFAULT false;

-- CreateEnum
CREATE TYPE "AlertKind" AS ENUM ('WEBHOOK', 'DISCORD', 'TELEGRAM', 'EMAIL');

-- CreateTable
CREATE TABLE "AdminServerAccess" (
    "adminId" TEXT NOT NULL,
    "serverId" TEXT NOT NULL,

    CONSTRAINT "AdminServerAccess_pkey" PRIMARY KEY ("adminId","serverId")
);

-- CreateTable
CREATE TABLE "AlertChannel" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "AlertKind" NOT NULL,
    "configEnc" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "events" TEXT[],
    "lastSentAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AlertChannel_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AdminServerAccess_serverId_idx" ON "AdminServerAccess"("serverId");

-- CreateIndex
CREATE UNIQUE INDEX "AlertChannel_name_key" ON "AlertChannel"("name");

-- AddForeignKey
ALTER TABLE "AdminServerAccess" ADD CONSTRAINT "AdminServerAccess_adminId_fkey" FOREIGN KEY ("adminId") REFERENCES "Admin"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdminServerAccess" ADD CONSTRAINT "AdminServerAccess_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "Server"("id") ON DELETE CASCADE ON UPDATE CASCADE;
