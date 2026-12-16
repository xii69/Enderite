-- A server may name the console line that means it is up (forks that do not print "Done (…)!")
ALTER TABLE "Server" ADD COLUMN "readyPattern" TEXT;
