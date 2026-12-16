-- AlterTable
ALTER TABLE "Node" ADD COLUMN "cordoned" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "maxServers" INTEGER,
ADD COLUMN "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN "pendingSecretEnc" TEXT;

-- CreateTable
CREATE TABLE "NodeEnrollment" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "nodeId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "NodeEnrollment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "NodeEnrollment_tokenHash_key" ON "NodeEnrollment"("tokenHash");
