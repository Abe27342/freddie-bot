import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb } from '../../db';
import { createPostgresPool } from '../../db/postgres';

vi.mock('../../db/postgres', () => ({
	createPostgresPool: vi.fn(),
}));

describe('PostgreSQL connection lifecycle', () => {
	let pool: pg.Pool;

	beforeEach(() => {
		vi.useFakeTimers();
		pool = new pg.Pool();
		vi.spyOn(pool, 'query').mockImplementation(() =>
			Promise.resolve({
				rows: [],
				rowCount: 0,
				command: 'SELECT',
				oid: 0,
				fields: [],
			})
		);
		vi.spyOn(pool, 'end').mockResolvedValue();
		vi.mocked(createPostgresPool).mockReturnValue(pool);
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.useRealTimers();
	});

	it('checks provisioning and cleans up on startup, hourly, and closes its pool', async () => {
		const db = await createDb();
		expect(pool.query).toHaveBeenCalledTimes(2);
		expect(pool.query).toHaveBeenNthCalledWith(
			1,
			expect.stringContaining('freddie_bot.custom_commands')
		);
		await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
		expect(pool.query).toHaveBeenCalledTimes(3);
		await db.close();
		expect(pool.end).toHaveBeenCalledOnce();
		await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
		expect(pool.query).toHaveBeenCalledTimes(3);
	});

	it('closes the pool and propagates startup provisioning failures', async () => {
		vi.mocked(pool.query).mockImplementationOnce(() =>
			Promise.reject(new Error('schema missing'))
		);
		await expect(createDb()).rejects.toThrow('schema missing');
		expect(pool.end).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('refuses startup when retention cleanup is unavailable', async () => {
		vi.mocked(pool.query)
			.mockImplementationOnce(() =>
				Promise.resolve({
					rows: [],
					rowCount: 0,
					command: 'SELECT',
					oid: 0,
					fields: [],
				})
			)
			.mockImplementationOnce(() =>
				Promise.reject(new Error('cleanup permission denied'))
			);
		await expect(createDb()).rejects.toThrow('cleanup permission denied');
		expect(pool.end).toHaveBeenCalledOnce();
		expect(vi.getTimerCount()).toBe(0);
	});

	it('surfaces background cleanup failures and retries on the next interval', async () => {
		const error = new Error('database unavailable');
		const log = vi.spyOn(console, 'error').mockImplementation(() => {});
		const db = await createDb();
		vi.mocked(pool.query).mockImplementationOnce(() =>
			Promise.reject(error)
		);
		await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
		expect(log).toHaveBeenCalledWith(
			'Failed to clean up expired PostgreSQL boss timers:',
			error
		);
		await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
		expect(pool.query).toHaveBeenCalledTimes(4);
		await db.close();
	});
});
