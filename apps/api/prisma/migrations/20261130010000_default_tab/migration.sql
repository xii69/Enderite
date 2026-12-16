-- The section of a server's page an administrator wants to open first (NULL: Overview)
ALTER TABLE "Admin" ADD COLUMN "defaultTab" TEXT;
