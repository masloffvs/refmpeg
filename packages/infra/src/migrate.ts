import { resolve } from 'node:path';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');

const client = postgres(url, { max: 1, onnotice: () => {} });
// Two migrators started at once must not race each other.
await client`select pg_advisory_lock(727001)`;
await migrate(drizzle(client), { migrationsFolder: resolve(import.meta.dir, '../drizzle') });
await client.end();
console.log('Migrations applied');
