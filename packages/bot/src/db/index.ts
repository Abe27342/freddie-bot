import { BossTimer, Reminder, DbId } from '../types';
import {
	createBossTimerStorage,
	deleteExpiredBossTimers,
} from './bossTimers.js';
import { createCustomCommandStorage } from './customCommands.js';
import { createPostgresPool } from './postgres.js';
import type { SqlClient } from './postgres';
import type { CustomCommand } from '../commands/custom.js';

export interface BossTimerStorage {
	addBossTimers(timer: BossTimer[]): Promise<void>;
	getExistingTimers(query?: BossTimerQuery): Promise<BossTimer[]>;
	clearBossTimer(
		name: string,
		channelId: string,
		channels: number[]
	): Promise<void>;
	markTimerReminderSent(
		name: string,
		channelId: string,
		channels: number[]
	): Promise<void>;
}

export interface BossTimerQuery {
	name?: string;
	channelId?: string;
	pendingOnly?: boolean;
}

export interface CustomCommandStorage {
	getCustomCommands(serverId?: string): Promise<CustomCommand[]>;
	getCustomCommand(
		serverId: string,
		commandName: string
	): Promise<CustomCommand | null>;
	replaceCustomCommands(
		serverId: string,
		commands: Omit<CustomCommand, 'serverId'>[]
	): Promise<void>;
}

export interface FreddieBotDb extends BossTimerStorage, CustomCommandStorage {
	getRemindersBefore(time: number): Promise<Reminder[]>;
	clearReminder(id: DbId): Promise<void>;
	addReminder(reminder: Reminder): Promise<void>;
	close(): Promise<void>;
}

export function createStorage(sql: SqlClient): Omit<FreddieBotDb, 'close'> {
	async function getRemindersBefore(time: number): Promise<Reminder[]> {
		const result = await sql.query<Reminder>(
			`SELECT id, expiration_ms::double precision AS expiration,
			        channel_id AS "channelId", message
			 FROM freddie_bot.reminders
			 WHERE expiration_ms < $1
			 ORDER BY expiration_ms, id`,
			[time]
		);
		return result.rows;
	}

	async function clearReminder(id: DbId): Promise<void> {
		await sql.query('DELETE FROM freddie_bot.reminders WHERE id = $1', [
			id,
		]);
	}

	async function addReminder(reminder: Reminder): Promise<void> {
		await sql.query(
			`INSERT INTO freddie_bot.reminders (id, expiration_ms, channel_id, message)
			 VALUES ($1, $2, $3, $4)`,
			[
				reminder.id,
				reminder.expiration,
				reminder.channelId,
				reminder.message,
			]
		);
	}

	return {
		getRemindersBefore,
		clearReminder,
		addReminder,
		...createBossTimerStorage(sql),
		...createCustomCommandStorage(sql),
	};
}

export async function createDb(): Promise<FreddieBotDb> {
	const pool = createPostgresPool();
	try {
		// Fail startup if provisioning is incomplete, even when a collection is unused.
		await pool.query(
			`SELECT id, expiration_ms, channel_id, message FROM freddie_bot.reminders LIMIT 0;
			 SELECT id, name, channel_id, channel, expiration_ms, reminder_sent, updated_at
			 FROM freddie_bot.boss_timers LIMIT 0;
			 SELECT server_id, command_name, response FROM freddie_bot.custom_commands LIMIT 0;`
		);
		await deleteExpiredBossTimers(pool);
	} catch (error) {
		await pool.end();
		throw error;
	}
	const cleanup = setInterval(() => {
		deleteExpiredBossTimers(pool).catch((error: unknown) => {
			console.error(
				'Failed to clean up expired PostgreSQL boss timers:',
				error
			);
		});
	}, 60 * 60 * 1000);
	cleanup.unref();
	console.log('Connected to PostgreSQL.');
	return {
		...createStorage(pool),
		close: async () => {
			clearInterval(cleanup);
			await pool.end();
		},
	};
}
