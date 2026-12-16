-- Custom CSS was removed. The personal layer is a column, the site-wide layer is a key inside the panel.appearance setting.
ALTER TABLE "Admin" DROP COLUMN IF EXISTS "customCss";
UPDATE "Setting" SET "value" = "value" - 'customCss'
  WHERE "key" = 'panel.appearance' AND jsonb_typeof("value") = 'object' AND "value" ? 'customCss';
