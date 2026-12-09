import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { createPool } from '../../lib/database.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

function runMigration(databaseUrl) {
  return new Promise(resolveResult => {
    const child = spawn(process.execPath, [resolve(root, 'scripts/migrate.mjs')], {
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.once('error', error => resolveResult({ code: 1, stdout, stderr: `${stderr}${error.message}` }));
    child.once('close', code => resolveResult({ code: code ?? 1, stdout, stderr }));
  });
}

export async function createTestDatabase(t) {
  const connectionString = process.env.TEST_DATABASE_URL;
  assert.ok(connectionString, 'TEST_DATABASE_URL must point to a disposable PostgreSQL database');

  const admin = new Pool({ connectionString });
  const schema = `test_${randomBytes(8).toString('hex')}`;
  await admin.query(`CREATE SCHEMA "${schema}"`);

  const url = new URL(connectionString);
  url.searchParams.set('options', `-c search_path=${schema}`);
  const databaseUrl = url.toString();
  const pools = [];
  function newPool() {
    const pool = createPool({ connectionString: databaseUrl });
    pools.push(pool);
    return pool;
  }
  const pool = newPool();

  t.after(async () => {
    for (const pool of pools) if (!pool.ended) await pool.end();
    await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.end();
  });

  return { pool, schema, newPool, runMigration: () => runMigration(databaseUrl) };
}
