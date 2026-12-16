-- AlterTable
ALTER TABLE "Server" ADD COLUMN "heapMode" TEXT NOT NULL DEFAULT 'AUTO',
ADD COLUMN "heapValue" INTEGER,
ADD COLUMN "flagPreset" TEXT NOT NULL DEFAULT 'NONE';

-- AlterTable
ALTER TABLE "Crash" ADD COLUMN "memory" JSONB;

-- AlterTable
ALTER TABLE "Node" ADD COLUMN "daemonProtocol" INTEGER;
