# PostgreSQL setup

Freddie uses PostgreSQL, including Azure Database for PostgreSQL Flexible Server.
An existing server can be shared with another application, but use dedicated
databases and restricted logins for Freddie production and preproduction.
Compute, connections, storage, maintenance, and the failure domain remain shared.

The application does not create or alter tables at startup. Provision the schema
before deploying this version. All application tables live in `freddie_bot`,
not `public`.

## 1. Provision databases and tables with psql

Use the server administrator or another account allowed to create databases and
roles. Configure `psql` to trust the server's current root CA, for example by
setting `PGSSLROOTCERT` to a trusted PEM CA bundle. Some `psql` installations do
not automatically use the system trust store. Keep certificate and hostname
verification enabled.

```powershell
psql "host=YOUR-SERVER.postgres.database.azure.com port=5432 dbname=postgres user=YOUR-ADMIN sslmode=verify-full" -W -v ON_ERROR_STOP=1
```

In the interactive admin session, run
[postgres-access.sql](../infra/postgres-access.sql) to create the logins/databases
and configure database access. It is safe to rerun if they already exist; it
does not reset passwords or remove data. It rejects privileged runtime logins
and unexpected effective database permissions.

```sql
\i 'C:/Code/freddie-bot/infra/postgres-access.sql'
\password freddie_bot_prod_app
\password freddie_bot_preprod_app
```

Skip `\password` if you already set the desired passwords. It prompts without
putting passwords into SQL files, shell history, or connection strings.
The access script can run while connected to `postgres`; it only changes
Freddie's named databases and roles, not other application databases.

Then apply [schema.sql](../packages/bot/sql/schema.sql) and
[postgres-runtime-grants.sql](../infra/postgres-runtime-grants.sql) to each database:

```sql
\connect freddie_bot_prod
\i 'C:/Code/freddie-bot/packages/bot/sql/schema.sql'
\i 'C:/Code/freddie-bot/infra/postgres-runtime-grants.sql'

\connect freddie_bot_preprod
\i 'C:/Code/freddie-bot/packages/bot/sql/schema.sql'
\i 'C:/Code/freddie-bot/infra/postgres-runtime-grants.sql'
```

Adjust paths for your checkout. They refer to the machine running `psql`, not
the database server. Forward slashes in these `psql` paths work on Windows.
For noninteractive execution, the scripts also support `psql ... -f PATH`.

The schema is transactional and deliberately fails if it already exists rather
than hiding a partially provisioned or incompatible schema. Do not apply it to
another application's database. If the schema already exists, skip its `\i`
and run only the grants script. Both setup scripts set `ON_ERROR_STOP`; if an
error leaves a transaction open, run `ROLLBACK;` before fixing it and retrying.

The grants script chooses the matching login from the current database and
refuses other databases. Runtime logins do not need ownership, schema creation,
database creation, or role creation. Run it as the schema-creating administrator:
its default privileges also grant access to future tables/sequences created by
that administrator. Objects created by a different owner need separate grants.
Do not use the unrestricted administrator as the runtime identity.

### Tables and data representation

- `reminders`: unique reminder ID, expiration in epoch milliseconds, Discord
  channel ID, message; indexed by expiration.
- `boss_timers`: internal identity ID, boss name, Discord channel ID, game
  channel, expiration in epoch milliseconds, reminder-sent flag, and last
  modification timestamp. Duplicate timer rows are intentionally permitted.
  Indexes cover channel/boss lookup and retention cleanup.
- `custom_commands`: primary key `(server_id, command_name)` and response.

Discord IDs and reminder IDs are text. Millisecond timestamps are `bigint` in SQL
and returned as JavaScript numbers without losing integer precision.

## 2. Configure connections

Set these variables separately for the production container, local development,
and administrative scripts:

```dotenv
PGHOST=YOUR-SERVER.postgres.database.azure.com
PGPORT=5432
PGDATABASE=freddie_bot_prod
PGUSER=freddie_bot_prod_app
PGPASSWORD=SET-IN-YOUR-SECRET-STORE
PGSSLMODE=verify-full
```

Use `freddie_bot_preprod` and `freddie_bot_preprod_app` for local/testing bots.
`PGDATABASE` must be explicit; the old `MONGODB_PREPRODUCTION` switch no longer
selects an environment. The repository-root `.env` is supported for local
development; injected environment variables take precedence.

TLS defaults to `verify-full` with certificate verification enabled. If Node's
trust store does not trust the server's certificate chain, set `PGSSLROOTCERT` to
a readable PEM CA bundle in the runtime environment. Do not disable certificate
verification to work around certificate problems. `PGSSLMODE=disable` is supported
only for a trusted local development server; other modes are rejected.

The pool has at most three connections per process, a ten-second connection
timeout, and a thirty-second idle timeout. Account for all bot replicas/revisions,
local instances, and administrative scripts in the server's connection budget.

Allow the bot's and workstation's network paths through the PostgreSQL
firewall/private network. Do not enable unrestricted public access. For Azure
Container Apps, set these environment variables and a secret reference for
`PGPASSWORD` in the revision. This repository does not update cloud settings
automatically.

## 3. Timer retention

Boss timers expire seven days after their last modification, not seven days
after their spawn time. `boss_timers.updated_at` records that timestamp, and
marking a timer's reminder sent refreshes it.

The bot deletes expired rows at startup and once per hour while running. Reads
also exclude expired timers immediately, even before physical cleanup runs.
Cleanup errors are logged. If the bot is stopped, cleanup resumes at startup.
No `pg_cron` or external service is required. `db.close()` releases the cleanup
timer and closes the pool.

Reminders do not have a TTL: due/overdue reminders must survive downtime so the
bot can send them after startup. They are deleted after processing as before.

## 4. Command registration

CI registers global commands using `update-commands:global`. It needs GitHub
secrets `DISCORD_TOKEN` and `CLIENT_ID`, but no database credentials or private
network access. It does not read or modify guild-specific custom commands.
PostgreSQL secrets in GitHub Actions are not required for this step or tests.

Deploy guild-specific custom commands locally from a workstation with an allowed
database network path, after building:

```powershell
pnpm --filter @freddie-bot/bot build
pnpm --filter @freddie-bot/bot update-commands:prod
```

This registers both global commands and guild custom commands. It uses local
PostgreSQL/Discord settings and `CUSTOM_COMMAND_GUILD_IDS` (including guilds whose
custom commands should be cleared). Local `update-commands` still registers
standard and custom commands in `LOCAL_TEST_SERVER_ID`.

## 5. Tests and rollout

Storage tests execute the real schema and queries using PGlite without an
external server:

```powershell
pnpm --filter @freddie-bot/bot test src/test/db src/test/deployCommands.spec.ts
```

PGlite does not validate Azure networking, TLS, authentication, server privileges,
or real multi-connection contention. Verify production-like connectivity and
command/reminder behavior against preproduction before enabling production.

This change switches runtime storage to PostgreSQL; there is no MongoDB fallback
or automatic import. Keep the new bot disabled until provisioning and any
required data transfer are complete, and stop all old writers before cutover.
Do not run both storage-backed bots concurrently. After PostgreSQL accepts new
writes or sends reminders, the old database is stale: reverting the image alone
could lose new state or resend notifications.
