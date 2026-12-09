import type { BossTimer } from '../types';
import type { BossTimerQuery, BossTimerStorage } from './index';
import type { SqlClient } from './postgres';

export const BOSS_TIMER_TTL_SECONDS = 7 * 24 * 60 * 60;

export async function deleteExpiredBossTimers(sql: SqlClient): Promise<void> {
	await sql.query(
		`DELETE FROM freddie_bot.boss_timers
		 WHERE updated_at <= statement_timestamp() - $1 * interval '1 second'`,
		[BOSS_TIMER_TTL_SECONDS]
	);
}

export function createBossTimerStorage(sql: SqlClient): BossTimerStorage {
	async function getExistingTimers(
		query: BossTimerQuery = {}
	): Promise<BossTimer[]> {
		const conditions = [
			`updated_at > statement_timestamp() - $1 * interval '1 second'`,
		];
		const values: unknown[] = [BOSS_TIMER_TTL_SECONDS];
		if (query.name !== undefined) {
			values.push(query.name);
			conditions.push(`name = $${values.length}`);
		}
		if (query.channelId !== undefined) {
			values.push(query.channelId);
			conditions.push(`channel_id = $${values.length}`);
		}
		if (query.pendingOnly) {
			conditions.push('NOT reminder_sent');
		}
		const result = await sql.query<BossTimer>(
			`SELECT name, channel_id AS "channelId", channel,
			        expiration_ms::double precision AS expiration,
			        reminder_sent AS "reminderSent"
			 FROM freddie_bot.boss_timers
			 WHERE ${conditions.join(' AND ')}
			 ORDER BY id`,
			values
		);
		return result.rows;
	}

	async function clearBossTimer(
		name: string,
		channelId: string,
		channels: number[]
	): Promise<void> {
		await sql.query(
			`DELETE FROM freddie_bot.boss_timers
			 WHERE name = $1 AND channel_id = $2 AND channel = ANY($3::integer[])`,
			[name, channelId, channels]
		);
	}

	async function addBossTimers(timersToInsert: BossTimer[]): Promise<void> {
		const validTimers = timersToInsert.filter(
			(t) => t && t.name && t.expiration && t.channel && t.channelId
		);
		if (validTimers.length !== timersToInsert.length) {
			console.warn(
				`Some timers were invalid and will not be inserted. Valid: ${validTimers.length}; supplied: ${timersToInsert.length}.`
			);
		}
		if (validTimers.length > 0) {
			await sql.query(
				`INSERT INTO freddie_bot.boss_timers
				 (name, channel_id, channel, expiration_ms, reminder_sent)
				 SELECT name, "channelId", channel, expiration, COALESCE("reminderSent", false)
				 FROM jsonb_to_recordset($1::jsonb) AS timer(
				     name text, "channelId" text, channel integer,
				     expiration bigint, "reminderSent" boolean
				 )`,
				[JSON.stringify(validTimers)]
			);
		}
	}

	async function markTimerReminderSent(
		name: string,
		channelId: string,
		channels: number[]
	): Promise<void> {
		await sql.query(
			`UPDATE freddie_bot.boss_timers
			 SET reminder_sent = true, updated_at = clock_timestamp()
			 WHERE name = $1 AND channel_id = $2 AND channel = ANY($3::integer[])`,
			[name, channelId, channels]
		);
	}

	return {
		getExistingTimers,
		clearBossTimer,
		addBossTimers,
		markTimerReminderSent,
	};
}
