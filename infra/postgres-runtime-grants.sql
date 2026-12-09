-- Run after schema.sql, as the administrator that creates application objects.
-- Selects the login from the current database; refuses other databases.
\set ON_ERROR_STOP on

BEGIN;
DO $$
BEGIN
    IF current_database() NOT IN ('freddie_bot_prod', 'freddie_bot_preprod') THEN
        RAISE EXCEPTION 'Connect to freddie_bot_prod or freddie_bot_preprod before applying runtime grants';
    END IF;
END $$;

SELECT CASE current_database()
    WHEN 'freddie_bot_prod' THEN 'freddie_bot_prod_app'
    WHEN 'freddie_bot_preprod' THEN 'freddie_bot_preprod_app'
END AS runtime_role
\gset

REVOKE CREATE ON SCHEMA public FROM PUBLIC, :"runtime_role";
REVOKE CREATE ON SCHEMA freddie_bot FROM PUBLIC, :"runtime_role";
GRANT USAGE ON SCHEMA freddie_bot TO :"runtime_role";
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA freddie_bot TO :"runtime_role";
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA freddie_bot TO :"runtime_role";

-- Defaults apply to future objects created by the administrator running this file.
ALTER DEFAULT PRIVILEGES IN SCHEMA freddie_bot
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"runtime_role";
ALTER DEFAULT PRIVILEGES IN SCHEMA freddie_bot
    GRANT USAGE, SELECT ON SEQUENCES TO :"runtime_role";
COMMIT;
\unset runtime_role
