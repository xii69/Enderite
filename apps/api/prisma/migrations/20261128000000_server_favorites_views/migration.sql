-- Per administrator: pinned servers and saved arrangements of the server list.
ALTER TABLE "Admin" ADD COLUMN "favoriteServers" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "Admin" ADD COLUMN "serverViews" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "Admin" ADD COLUMN "quickCommands" TEXT[] DEFAULT ARRAY[]::TEXT[];
