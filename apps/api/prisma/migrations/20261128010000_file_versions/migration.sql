-- Earlier versions of text files edited in the panel (so a change can be taken back).
CREATE TABLE "FileVersion" (
    "id" TEXT NOT NULL,
    "serverId" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "adminName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FileVersion_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "FileVersion_serverId_path_createdAt_idx" ON "FileVersion"("serverId", "path", "createdAt");
ALTER TABLE "FileVersion" ADD CONSTRAINT "FileVersion_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "Server"("id") ON DELETE CASCADE ON UPDATE CASCADE;
