-- CreateTable
CREATE TABLE "PluginProfile" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "software" "SoftwareType" NOT NULL,
    "items" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PluginProfile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PluginProfile_name_key" ON "PluginProfile"("name");
