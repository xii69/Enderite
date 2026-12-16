-- CreateEnum
CREATE TYPE "JavaRuntimeStatus" AS ENUM ('INSTALLING', 'READY', 'FAILED');

-- AlterTable
ALTER TABLE "Server" ADD COLUMN "programArgs" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN "javaRuntimeId" TEXT;

-- CreateTable
CREATE TABLE "JavaRuntime" (
    "id" TEXT NOT NULL,
    "nodeId" TEXT NOT NULL,
    "vendor" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "major" INTEGER NOT NULL DEFAULT 0,
    "version" TEXT,
    "versionText" TEXT,
    "sourceUrl" TEXT,
    "sha256" TEXT,
    "sizeBytes" BIGINT,
    "status" "JavaRuntimeStatus" NOT NULL DEFAULT 'INSTALLING',
    "progress" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "daemonJobId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "JavaRuntime_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "JavaRuntime_nodeId_idx" ON "JavaRuntime"("nodeId");

-- AddForeignKey
ALTER TABLE "Server" ADD CONSTRAINT "Server_javaRuntimeId_fkey" FOREIGN KEY ("javaRuntimeId") REFERENCES "JavaRuntime"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JavaRuntime" ADD CONSTRAINT "JavaRuntime_nodeId_fkey" FOREIGN KEY ("nodeId") REFERENCES "Node"("id") ON DELETE CASCADE ON UPDATE CASCADE;
