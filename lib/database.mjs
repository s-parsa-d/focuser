import pg from 'pg';

const { Pool } = pg;

export function createPool({ connectionString = process.env.DATABASE_URL, max = 10 } = {}) {
  if (!connectionString) throw new Error('DATABASE_URL is required');
  const pool = new Pool({
    connectionString, max, application_name: 'hamdars',
    connectionTimeoutMillis: 5000,
    statement_timeout: 10000,
    types: {
      getTypeParser(oid, format) {
        if (oid === 20 && format !== 'binary') return value => {
          const number = Number(value);
          if (!Number.isSafeInteger(number)) throw new RangeError('PostgreSQL integer exceeds JavaScript safe range');
          return number;
        };
        return pg.types.getTypeParser(oid, format);
      },
    },
  });
  pool.on('error', error => console.error('Idle PostgreSQL connection failed:', error.code || error.name));
  return pool;
}
