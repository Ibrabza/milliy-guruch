import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { pool } from './pool.ts';

/**
 * Migration runner.
 *
 * Applies every .sql file in api/migrations in filename order, exactly once.
 * Each file runs inside its own transaction, so a failing migration leaves the
 * database on the last good version instead of half migrated. Do not put
 * BEGIN/COMMIT inside a migration file.
 *
 * Applied files are recorded in schema_migrations together with a checksum;
 * editing a file that has already been applied is reported as an error rather
 * than silently ignored.
 */

interface Migration {
  filename: string;
  sql: string;
  checksum: string;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.resolve(here, '../../migrations');

const BOOTSTRAP = `
  CREATE TABLE IF NOT EXISTS schema_migrations (
    filename   text        PRIMARY KEY,
    checksum   text        NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now()
  )
`;

function checksum(contents: string): string {
  return createHash('sha256').update(contents).digest('hex');
}

async function loadMigrations(): Promise<Migration[]> {
  const entries = await readdir(migrationsDir);
  const files = entries.filter((name) => name.endsWith('.sql')).sort();

  return Promise.all(
    files.map(async (filename) => {
      const sql = await readFile(path.join(migrationsDir, filename), 'utf8');
      return { filename, sql, checksum: checksum(sql) };
    }),
  );
}

export async function migrate(): Promise<void> {
  const client = await pool.connect();
  let applied = 0;

  try {
    await client.query(BOOTSTRAP);

    const migrations = await loadMigrations();
    const { rows } = await client.query<{ filename: string; checksum: string }>(
      'SELECT filename, checksum FROM schema_migrations',
    );
    const alreadyApplied = new Map(rows.map((row) => [row.filename, row.checksum]));

    for (const migration of migrations) {
      const previous = alreadyApplied.get(migration.filename);

      if (previous !== undefined) {
        if (previous !== migration.checksum) {
          throw new Error(
            `${migration.filename} has changed since it was applied. ` +
              'Migrations are immutable: add a new file instead of editing this one.',
          );
        }
        continue;
      }

      process.stdout.write(`  applying ${migration.filename} ... `);

      try {
        await client.query('BEGIN');
        await client.query(migration.sql);
        await client.query('INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)', [
          migration.filename,
          migration.checksum,
        ]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        process.stdout.write('failed\n');
        throw err;
      }

      process.stdout.write('ok\n');
      applied += 1;
    }

    console.log(
      applied === 0
        ? 'Database is up to date, no migrations to apply.'
        : `Applied ${applied} migration(s).`,
    );
  } finally {
    client.release();
  }
}

// Only self-execute when run directly (`npm run db:migrate`), so the test
// harness can import and call migrate() without the process.exit/pool.end.
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await migrate();
  } catch (err) {
    console.error('Migration failed:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}
