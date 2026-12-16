-- CreateTable
CREATE TABLE "ServerMetricSample" (
    "id" BIGSERIAL NOT NULL,
    "serverId" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cpuPercent" DOUBLE PRECISION NOT NULL,
    "memoryBytes" BIGINT NOT NULL,
    "memoryLimitBytes" BIGINT NOT NULL,
    "netRxBytes" BIGINT NOT NULL,
    "netTxBytes" BIGINT NOT NULL,
    "diskUsedBytes" BIGINT NOT NULL,

    CONSTRAINT "ServerMetricSample_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ServerMetricSample_serverId_at_idx" ON "ServerMetricSample"("serverId", "at");

-- AddForeignKey
ALTER TABLE "ServerMetricSample" ADD CONSTRAINT "ServerMetricSample_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "Server"("id") ON DELETE CASCADE ON UPDATE CASCADE;

