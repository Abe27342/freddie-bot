import { describe, expect, it, vi } from 'vitest';

const script = '../../scripts/deploy-commands.js';
const { deployCommands } = await import(script);

function setup() {
	const db = {
		getCustomCommands: vi.fn(async () => [
			{
				serverId: 'guild',
				commandName: 'custom-test',
				response: 'hello',
			},
		]),
		close: vi.fn(async () => {}),
	};
	return {
		db,
		openDb: vi.fn(async () => db),
		rest: { put: vi.fn(async () => []) },
		env: { CLIENT_ID: 'application', DEPLOY_EVERYWHERE: 'true' },
	};
}

describe('command deployment scopes', () => {
	it('deploys globals in CI without opening a database or touching guild commands', async () => {
		const options = setup();
		await deployCommands({
			...options,
			env: {
				...options.env,
				GLOBAL_COMMANDS_ONLY: 'true',
				CUSTOM_COMMAND_GUILD_IDS: 'guild,stale-guild',
			},
		});
		expect(options.openDb).not.toHaveBeenCalled();
		expect(options.rest.put).toHaveBeenCalledOnce();
		expect(options.rest.put).toHaveBeenCalledWith(
			'/applications/application/commands',
			{ body: expect.any(Array) }
		);
	});

	it('keeps global and guild custom command deployment available locally', async () => {
		const options = setup();
		await deployCommands({
			...options,
			env: { ...options.env, CUSTOM_COMMAND_GUILD_IDS: 'stale-guild' },
		});
		expect(options.openDb).toHaveBeenCalledOnce();
		expect(options.rest.put).toHaveBeenCalledTimes(3);
		expect(options.rest.put).toHaveBeenCalledWith(
			'/applications/application/guilds/guild/commands',
			{ body: [expect.objectContaining({ name: 'custom-test' })] }
		);
		expect(options.rest.put).toHaveBeenCalledWith(
			'/applications/application/guilds/stale-guild/commands',
			{ body: [] }
		);
		expect(options.db.close).toHaveBeenCalledOnce();
	});

	it('preserves local test-guild deployment', async () => {
		const options = setup();
		await deployCommands({
			...options,
			env: { CLIENT_ID: 'application', LOCAL_TEST_SERVER_ID: 'guild' },
		});
		expect(options.rest.put).toHaveBeenCalledOnce();
		expect(options.rest.put).toHaveBeenCalledWith(
			'/applications/application/guilds/guild/commands',
			{
				body: expect.arrayContaining([
					expect.objectContaining({ name: 'custom-test' }),
				]),
			}
		);
		expect(options.db.close).toHaveBeenCalledOnce();
	});

	it('rejects conflicting deployment modes before accessing Discord or the database', async () => {
		const options = setup();
		await expect(
			deployCommands({
				...options,
				env: { CLIENT_ID: 'application', GLOBAL_COMMANDS_ONLY: 'true' },
			})
		).rejects.toThrow('requires DEPLOY_EVERYWHERE');
		expect(options.openDb).not.toHaveBeenCalled();
		expect(options.rest.put).not.toHaveBeenCalled();
	});

	it('closes the local database and propagates Discord registration failures', async () => {
		const options = setup();
		options.rest.put.mockRejectedValueOnce(
			new Error('Discord unavailable')
		);
		await expect(deployCommands(options)).rejects.toThrow(
			'Discord unavailable'
		);
		expect(options.db.close).toHaveBeenCalledOnce();
	});
});
