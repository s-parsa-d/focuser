import { readdir, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export async function migrate(pool, { migrationsDir = resolve(root, 'migrations') } = {}) {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1, $2)', [807_241, 1]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    const names = (await readdir(migrationsDir))
      .filter(name => /^\d{3}_[a-z0-9_]+\.sql$/.test(name))
      .sort();
    for (const name of names) {
      const { rows } = await client.query('SELECT 1 FROM schema_migrations WHERE name=$1', [name]);
      if (rows.length) continue;
      const sql = await readFile(resolve(migrationsDir, name), 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO schema_migrations(name) VALUES($1)', [name]);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
  } finally {
    try { await client.query('SELECT pg_advisory_unlock($1, $2)', [807_241, 1]); }
    finally { client.release(); }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { createPool } = await import('../lib/database.mjs');
  const pool = createPool();
  try {
    await migrate(pool);
    console.log('Database migrations are up to date.');
  } finally {
    await pool.end();
  }
}
