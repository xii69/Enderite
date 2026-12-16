-- AlterTable
ALTER TABLE "Server" ADD COLUMN     "envVars" JSONB NOT NULL DEFAULT '{}';

-- AlterTable
ALTER TABLE "DockerContainer" ADD COLUMN     "fontsNote" TEXT,
ADD COLUMN     "fontsOk" BOOLEAN;
