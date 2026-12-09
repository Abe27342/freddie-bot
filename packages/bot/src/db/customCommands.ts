import type { CustomCommand } from '../commands/custom';
import type { CustomCommandStorage } from './index';
import type { SqlClient } from './postgres';

export function createCustomCommandStorage(
	sql: SqlClient
): CustomCommandStorage {
	async function getCustomCommands(
		serverId?: string
	): Promise<CustomCommand[]> {
		const result = await sql.query<CustomCommand>(
			`SELECT server_id AS "serverId", command_name AS "commandName", response
			 FROM freddie_bot.custom_commands
			 ${serverId === undefined ? '' : 'WHERE server_id = $1'}
			 ORDER BY server_id, command_name`,
			serverId === undefined ? [] : [serverId]
		);
		return result.rows;
	}

	async function getCustomCommand(
		serverId: string,
		commandName: string
	): Promise<CustomCommand | null> {
		const result = await sql.query<CustomCommand>(
			`SELECT server_id AS "serverId", command_name AS "commandName", response
			 FROM freddie_bot.custom_commands
			 WHERE server_id = $1 AND command_name = $2`,
			[serverId, commandName]
		);
		return result.rows[0] ?? null;
	}

	async function replaceCustomCommands(
		serverId: string,
		replacements: Omit<CustomCommand, 'serverId'>[]
	): Promise<void> {
		// One statement makes the upserts and stale-command removal atomic.
		await sql.query(
			`WITH desired AS (
			     SELECT "commandName" AS name, response
			     FROM jsonb_to_recordset($2::jsonb)
			          AS command("commandName" text, response text)
			 ), upserted AS (
			     INSERT INTO freddie_bot.custom_commands (server_id, command_name, response)
			     SELECT $1, name, response FROM desired
			     ON CONFLICT (server_id, command_name)
			     DO UPDATE SET response = EXCLUDED.response
			 )
			 DELETE FROM freddie_bot.custom_commands
			 WHERE server_id = $1
			   AND command_name NOT IN (SELECT name FROM desired)`,
			[serverId, JSON.stringify(replacements)]
		);
	}

	return {
		getCustomCommands,
		getCustomCommand,
		replaceCustomCommands,
	};
}
