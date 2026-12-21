-- Icons an administrator chose for the sidebar's categories (empty: the defaults)
ALTER TABLE "Admin" ADD COLUMN "categoryIcons" JSONB NOT NULL DEFAULT '{}';
-- A server's own icon and colour (NULL: automatic), and the number automatic ones are picked by
ALTER TABLE "Server" ADD COLUMN "icon" TEXT;
ALTER TABLE "Server" ADD COLUMN "iconColor" TEXT;
ALTER TABLE "Server" ADD COLUMN "iconSlot" SERIAL NOT NULL;
