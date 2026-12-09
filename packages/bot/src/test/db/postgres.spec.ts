import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from 'vitest';
import { createStorage } from '../../db';
import {
	BOSS_TIMER_TTL_SECONDS,
	deleteExpiredBossTimers,
} from '../../db/bossTimers';
import { postgresConfig } from '../../db/postgres';
import type { BossTimer, DbId, Reminder } from '../../types';

describe('PostgreSQL storage', () => {
	const sql = new PGlite();
	const storage = createStorage(sql);
	const timer: BossTimer = {
		name: 'manon',
		channelId: '1234567890123456789',
		channel: 1,
		expiration: 1789041600123,
	};

	beforeAll(async () => {
		await sql.exec(
			await readFile(
				new URL('../../../sql/schema.sql', import.meta.url),
				'utf8'
			)
		);
	});

	beforeEach(async () => {
		await sql.exec(
			`TRUNCATE freddie_bot.reminders, freddie_bot.boss_timers,
			 freddie_bot.custom_commands RESTART IDENTITY`
		);
	});

	afterAll(async () => {
		await sql.close();
	});

	it('round trips reminders without losing timestamp precision or Discord IDs', async () => {
		const reminder: Reminder = {
			id: '12345678-1234-1234-1234-123456789abc' as DbId,
			expiration: 1789041600123,
			channelId: '1234567890123456789',
			message: "It's time! $1 '; DROP TABLE reminders; --",
		};
		await storage.addReminder(reminder);
		await expect(
			storage.getRemindersBefore(reminder.expiration)
		).resolves.toEqual([]);
		await expect(
			storage.getRemindersBefore(reminder.expiration + 1)
		).resolves.toEqual([reminder]);
		await storage.clearReminder(reminder.id);
		await expect(
			storage.getRemindersBefore(reminder.expiration + 1)
		).resolves.toEqual([]);
	});

	it('enforces unique reminder IDs instead of duplicating reminders on retries', async () => {
		const reminder: Reminder = {
			id: 'reminder-id' as DbId,
			expiration: 1789041600123,
			channelId: 'channel',
			message: 'message',
		};
		await storage.addReminder(reminder);
		await expect(storage.addReminder(reminder)).rejects.toThrow();
	});

	it('scopes timers by boss and Discord channel, and only marks selected game channels', async () => {
		await storage.addBossTimers([
			timer,
			{ ...timer, channel: 2 },
			{ ...timer, channelId: 'another-discord-channel' },
			{ ...timer, name: 'horntail' },
		]);
		await storage.markTimerReminderSent(timer.name, timer.channelId, [1]);
		await expect(
			storage.getExistingTimers({
				name: timer.name,
				channelId: timer.channelId,
			})
		).resolves.toEqual([
			{ ...timer, reminderSent: true },
			{ ...timer, channel: 2, reminderSent: false },
		]);
		await expect(
			storage.getExistingTimers({
				name: timer.name,
				channelId: timer.channelId,
				pendingOnly: true,
			})
		).resolves.toEqual([{ ...timer, channel: 2, reminderSent: false }]);
		await storage.clearBossTimer(timer.name, timer.channelId, [1]);
		expect(await storage.getExistingTimers()).toHaveLength(3);
		await storage.clearBossTimer(timer.name, timer.channelId, []);
		expect(await storage.getExistingTimers()).toHaveLength(3);
	});

	it('preserves duplicate timers, old spawn times, and explicitly sent flags', async () => {
		await storage.addBossTimers([
			{ ...timer, expiration: 1000 },
			{ ...timer, expiration: 1000, reminderSent: true },
		]);
		expect(await storage.getExistingTimers()).toHaveLength(2);
		expect(
			await storage.getExistingTimers({ pendingOnly: true })
		).toHaveLength(1);
	});

	it('logs and excludes incomplete timers as before', async () => {
		const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
		try {
			await storage.addBossTimers([timer, { ...timer, name: '' }]);
			expect(warning).toHaveBeenCalledOnce();
			expect(await storage.getExistingTimers()).toHaveLength(1);
		} finally {
			warning.mockRestore();
		}
	});

	it('filters and deletes timers seven days after modification, not spawn time', async () => {
		await storage.addBossTimers([timer, { ...timer, channel: 2 }]);
		await sql.query(
			`UPDATE freddie_bot.boss_timers
			 SET updated_at = clock_timestamp() - $1 * interval '1 second'
			 WHERE channel = 1`,
			[BOSS_TIMER_TTL_SECONDS + 1]
		);
		await expect(storage.getExistingTimers()).resolves.toEqual([
			{ ...timer, channel: 2, reminderSent: false },
		]);
		await deleteExpiredBossTimers(sql);
		const { rows } = await sql.query<{ count: number }>(
			'SELECT count(*)::integer AS count FROM freddie_bot.boss_timers'
		);
		expect(rows[0].count).toBe(1);
	});

	it('refreshes timer retention when marking a reminder sent', async () => {
		await storage.addBossTimers([timer]);
		await sql.exec(
			`UPDATE freddie_bot.boss_timers
			 SET updated_at = clock_timestamp() - interval '6 days 23 hours'`
		);
		await storage.markTimerReminderSent(timer.name, timer.channelId, [1]);
		const { rows } = await sql.query<{ refreshed: boolean }>(
			`SELECT updated_at > clock_timestamp() - interval '1 minute' AS refreshed
			 FROM freddie_bot.boss_timers`
		);
		expect(rows[0].refreshed).toBe(true);
	});

	it('lists and looks up custom commands within the correct server', async () => {
		await storage.replaceCustomCommands('guild-1', [
			{ commandName: 'hello', response: "Hi ' there $1" },
		]);
		await storage.replaceCustomCommands('guild-2', [
			{ commandName: 'hello', response: 'Different response' },
		]);
		expect(await storage.getCustomCommands()).toHaveLength(2);
		await expect(storage.getCustomCommands('guild-1')).resolves.toEqual([
			{
				serverId: 'guild-1',
				commandName: 'hello',
				response: "Hi ' there $1",
			},
		]);
		await expect(
			storage.getCustomCommand('guild-2', 'hello')
		).resolves.toMatchObject({ response: 'Different response' });
		await expect(
			storage.getCustomCommand('guild-1', "' OR true --")
		).resolves.toBeNull();
	});

	it('atomically replaces a server command set without changing other servers', async () => {
		await storage.replaceCustomCommands('guild-1', [
			{ commandName: 'old', response: 'stale' },
			{ commandName: 'keep', response: 'old response' },
		]);
		await storage.replaceCustomCommands('guild-2', [
			{ commandName: 'other', response: 'untouched' },
		]);
		await storage.replaceCustomCommands('guild-1', [
			{ commandName: 'keep', response: 'new response' },
			{ commandName: 'new', response: 'new command' },
		]);
		await expect(storage.getCustomCommands('guild-1')).resolves.toEqual([
			{
				serverId: 'guild-1',
				commandName: 'keep',
				response: 'new response',
			},
			{
				serverId: 'guild-1',
				commandName: 'new',
				response: 'new command',
			},
		]);
		await expect(
			storage.replaceCustomCommands('guild-1', [
				{ commandName: 'duplicate', response: 'a' },
				{ commandName: 'duplicate', response: 'b' },
			])
		).rejects.toThrow();
		expect(await storage.getCustomCommands('guild-1')).toHaveLength(2);
		await storage.replaceCustomCommands('guild-1', []);
		expect(await storage.getCustomCommands('guild-1')).toHaveLength(0);
		expect(await storage.getCustomCommands('guild-2')).toHaveLength(1);
	});

	it('works with the documented runtime grants without schema ownership', async () => {
		const script = await readFile(
			new URL(
				'../../../../../infra/postgres-runtime-grants.sql',
				import.meta.url
			),
			'utf8'
		);
		const grants = script
			.slice(script.indexOf('REVOKE CREATE'), script.indexOf('\\unset'))
			.replaceAll(':"runtime_role"', '"freddie_test_runtime"');
		await sql.exec('CREATE ROLE freddie_test_runtime NOLOGIN');
		await sql.exec(`BEGIN;\n${grants}`);
		await sql.exec(
			`CREATE TABLE freddie_bot.future_grants_test (id integer);
			 SET ROLE freddie_test_runtime`
		);
		try {
			await storage.addBossTimers([timer]);
			await storage.markTimerReminderSent(timer.name, timer.channelId, [
				1,
			]);
			expect(await storage.getExistingTimers()).toHaveLength(1);
			await storage.clearBossTimer(timer.name, timer.channelId, [1]);
			await deleteExpiredBossTimers(sql);
			await storage.replaceCustomCommands('guild', [
				{ commandName: 'hello', response: 'hello' },
			]);
			expect(await storage.getCustomCommands()).toHaveLength(1);
			await sql.exec(
				'INSERT INTO freddie_bot.future_grants_test (id) VALUES (1)'
			);
			await expect(
				sql.exec('CREATE TABLE freddie_bot.unauthorized (id integer)')
			).rejects.toThrow('permission denied');
		} finally {
			await sql.exec('RESET ROLE');
		}
	});

	it('refuses runtime grants in an unrelated database', async () => {
		const script = await readFile(
			new URL(
				'../../../../../infra/postgres-runtime-grants.sql',
				import.meta.url
			),
			'utf8'
		);
		const guard = script.slice(
			script.indexOf('DO $$'),
			script.indexOf('SELECT CASE')
		);
		await expect(sql.exec(guard)).rejects.toThrow(
			'Connect to freddie_bot_prod or freddie_bot_preprod'
		);
	});
});

describe('PostgreSQL connection configuration', () => {
	const env = {
		PGHOST: 'example.postgres.database.azure.com',
		PGDATABASE: 'freddie',
		PGUSER: 'freddie_bot',
		PGPASSWORD: 'test-password',
	};

	it('uses a small pool and verified TLS by default', () => {
		expect(postgresConfig(env)).toMatchObject({
			max: 3,
			connectionTimeoutMillis: 10000,
			ssl: { rejectUnauthorized: true },
			database: 'freddie',
		});
	});

	it('allows explicit plaintext for a local development server', () => {
		expect(postgresConfig({ ...env, PGSSLMODE: 'disable' }).ssl).toBe(
			false
		);
	});

	it('rejects implicit databases, invalid ports, and insecure SSL modes', () => {
		expect(() => postgresConfig({ ...env, PGDATABASE: '' })).toThrow(
			'PGDATABASE'
		);
		expect(() => postgresConfig({ ...env, PGPORT: '0' })).toThrow('PGPORT');
		expect(() => postgresConfig({ ...env, PGPORT: '5432x' })).toThrow(
			'PGPORT'
		);
		expect(() => postgresConfig({ ...env, PGSSLMODE: 'require' })).toThrow(
			'PGSSLMODE'
		);
	});
});
