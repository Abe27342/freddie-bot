import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as dotenv from 'dotenv';
import pg from 'pg';
import type { PoolConfig, QueryResultRow } from 'pg';

dotenv.config({
	path: resolve(dirname(fileURLToPath(import.meta.url)), '../../../../.env'),
});

export interface SqlClient {
	query<Row extends QueryResultRow = QueryResultRow>(
		text: string,
		values?: unknown[]
	): Promise<{ rows: Row[] }>;
}

export function postgresConfig(
	env: NodeJS.ProcessEnv = process.env
): PoolConfig {
	for (const name of ['PGHOST', 'PGDATABASE', 'PGUSER']) {
		if (!env[name]?.trim()) {
			throw new Error(`${name} must be set explicitly.`);
		}
	}
	const port = Number(env.PGPORT ?? '5432');
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		throw new Error('PGPORT must be an integer between 1 and 65535.');
	}
	const sslMode = env.PGSSLMODE ?? 'verify-full';
	if (sslMode !== 'verify-full' && sslMode !== 'disable') {
		throw new Error('PGSSLMODE must be verify-full or disable.');
	}
	return {
		host: env.PGHOST,
		port,
		database: env.PGDATABASE,
		user: env.PGUSER,
		password: env.PGPASSWORD,
		ssl:
			sslMode === 'disable'
				? false
				: {
						rejectUnauthorized: true,
						...(env.PGSSLROOTCERT
							? { ca: readFileSync(env.PGSSLROOTCERT, 'utf8') }
							: {}),
				  },
		max: 3,
		idleTimeoutMillis: 30_000,
		connectionTimeoutMillis: 10_000,
		application_name: 'freddie-bot',
	};
}

export function createPostgresPool(
	onError: (error: Error) => void = (error) => {
		console.error(
			'Unexpected error on an idle PostgreSQL connection:',
			error
		);
	}
): pg.Pool {
	const pool = new pg.Pool(postgresConfig());
	pool.on('error', onError);
	return pool;
}
