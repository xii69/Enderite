-- Language, theme and custom CSS an administrator chose for their own account (NULL: follow the panel's defaults)
ALTER TABLE "Admin" ADD COLUMN "language" TEXT;
ALTER TABLE "Admin" ADD COLUMN "theme" TEXT;
ALTER TABLE "Admin" ADD COLUMN "customCss" TEXT;
