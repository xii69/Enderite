-- MariaDB's connection limit for managed instances (NULL: MariaDB's own default of 151, as before)
ALTER TABLE "DbInstance" ADD COLUMN "maxConnections" INTEGER;
