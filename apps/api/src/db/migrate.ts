import { createHash, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from 'pg';

export interface MigrateResult {
  applied: string[];
  alreadyApplied: string[];
}

/**
 * Applies prisma/migrations/*\/migration.sql in order, recording them in `_prisma_migrations`
 * (same table/columns as `prisma migrate deploy`, so the native CLI stays interchangeable).
 * Never skips, never edits history: a changed checksum or a failed prior migration aborts.
 * Each migration runs in its own transaction; a failure rolls that migration back and is recorded.
 */
export async function runMigrations(databaseUrl: string, migrationsDir: string, log: (m: string) => void = () => undefined): Promise<MigrateResult> {
  if (!existsSync(migrationsDir)) throw new Error(`Migrations directory not found: ${migrationsDir}`);
  const dirs = readdirSync(migrationsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(migrationsDir, d.name, 'migration.sql')))
    .map((d) => d.name)
    .sort();

  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  const result: MigrateResult = { applied: [], alreadyApplied: [] };
  try {
    // Serialise concurrent runners.
    await client.query('SELECT pg_advisory_lock(7_419_001)');
    await client.query(`CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
      "id" VARCHAR(36) PRIMARY KEY NOT NULL,
      "checksum" VARCHAR(64) NOT NULL,
      "finished_at" TIMESTAMPTZ,
      "migration_name" VARCHAR(255) NOT NULL,
      "logs" TEXT,
      "rolled_back_at" TIMESTAMPTZ,
      "started_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
      "applied_steps_count" INTEGER NOT NULL DEFAULT 0
    )`);
    const { rows } = await client.query<{ migration_name: string; checksum: string; finished_at: Date | null; rolled_back_at: Date | null }>(
      'SELECT migration_name, checksum, finished_at, rolled_back_at FROM "_prisma_migrations"',
    );
    const byName = new Map(rows.filter((r) => !r.rolled_back_at).map((r) => [r.migration_name, r]));

    const unknown = [...byName.keys()].filter((n) => !dirs.includes(n));
    if (unknown.length) throw new Error(`Database has migrations missing from this build: ${unknown.join(', ')}`);

    for (const name of dirs) {
      const sql = readFileSync(join(migrationsDir, name, 'migration.sql'), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const prev = byName.get(name);
      if (prev) {
        if (!prev.finished_at) throw new Error(`Migration ${name} previously failed; resolve manually before continuing`);
        if (prev.checksum !== checksum) throw new Error(`Migration ${name} was modified after being applied (checksum mismatch)`);
        result.alreadyApplied.push(name);
        continue;
      }
      log(`Applying ${name}`);
      const id = randomUUID();
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query(
          'INSERT INTO "_prisma_migrations" (id, checksum, migration_name, finished_at, applied_steps_count) VALUES ($1,$2,$3,now(),1)',
          [id, checksum, name],
        );
        await client.query('COMMIT');
        result.applied.push(name);
      } catch (e) {
        await client.query('ROLLBACK');
        await client.query(
          'INSERT INTO "_prisma_migrations" (id, checksum, migration_name, logs, started_at) VALUES ($1,$2,$3,$4,now())',
          [id, checksum, name, String((e as Error).message)],
        );
        throw new Error(`Migration ${name} failed and was rolled back: ${(e as Error).message}`);
      }
    }
    return result;
  } finally {
    await client.query('SELECT pg_advisory_unlock(7_419_001)').catch(() => undefined);
    await client.end();
  }
}
