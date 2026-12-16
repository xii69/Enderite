-- AlterTable
ALTER TABLE "Server" ADD COLUMN     "desiredRunning" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "eulaAcceptedAt" TIMESTAMP(3),
ADD COLUMN     "jarFileName" TEXT NOT NULL DEFAULT 'server.jar',
ADD COLUMN     "javaImage" TEXT NOT NULL DEFAULT 'eclipse-temurin:21-jre',
ADD COLUMN     "lastError" TEXT;

-- AlterTable
ALTER TABLE "Installation" ADD COLUMN     "daemonJobId" TEXT,
ADD COLUMN     "error" TEXT;

