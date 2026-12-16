-- Built-in SFTP: one account per server (a password verifier, never the password).
CREATE TABLE "ServerSftp" (
    "serverId" TEXT NOT NULL,
    "username" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "readOnly" BOOLEAN NOT NULL DEFAULT false,
    "iterations" INTEGER NOT NULL,
    "salt" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "passwordSetAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "ServerSftp_pkey" PRIMARY KEY ("serverId")
);
CREATE UNIQUE INDEX "ServerSftp_username_key" ON "ServerSftp"("username");
ALTER TABLE "ServerSftp" ADD CONSTRAINT "ServerSftp_serverId_fkey" FOREIGN KEY ("serverId") REFERENCES "Server"("id") ON DELETE CASCADE ON UPDATE CASCADE;
