import path from 'node:path';
import { defineConfig } from 'prisma/config';

// Prisma 7: the connection URL lives here, not in schema.prisma. `prisma generate` does not connect, but the
// config is validated, so DATABASE_URL must be set (the installer exports it for the build).
export default defineConfig({
  schema: path.join('prisma', 'schema.prisma'),
  datasource: { url: process.env.DATABASE_URL ?? '' },
});
