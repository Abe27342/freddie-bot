-- Run as the administrator from any database, including postgres.
-- Safe to rerun; passwords are set separately with \password.
\set ON_ERROR_STOP on

BEGIN;
DO $$
DECLARE
    runtime_role name;
BEGIN
    FOREACH runtime_role IN ARRAY ARRAY['freddie_bot_prod_app', 'freddie_bot_preprod_app'] LOOP
        IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = runtime_role) THEN
            EXECUTE format('CREATE ROLE %I LOGIN', runtime_role);
        ELSIF EXISTS (
            SELECT FROM pg_roles r WHERE r.rolname = runtime_role AND (
                NOT r.rolcanlogin OR r.rolsuper OR r.rolcreatedb OR r.rolcreaterole
                OR r.rolreplication OR r.rolbypassrls
                OR EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid)
            )
        ) THEN
            RAISE EXCEPTION '% must be an unprivileged, standalone login', runtime_role;
        END IF;
    END LOOP;
END $$;
COMMIT;

-- CREATE DATABASE cannot run inside a transaction.
SELECT format('CREATE DATABASE %I', database_name)
FROM (VALUES ('freddie_bot_prod'), ('freddie_bot_preprod')) AS databases(database_name)
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = database_name)
\gexec

BEGIN;
GRANT CONNECT ON DATABASE freddie_bot_prod, freddie_bot_preprod TO CURRENT_USER;
REVOKE ALL ON DATABASE freddie_bot_prod FROM PUBLIC, freddie_bot_prod_app, freddie_bot_preprod_app;
REVOKE ALL ON DATABASE freddie_bot_preprod FROM PUBLIC, freddie_bot_prod_app, freddie_bot_preprod_app;
GRANT CONNECT ON DATABASE freddie_bot_prod TO freddie_bot_prod_app;
GRANT CONNECT ON DATABASE freddie_bot_preprod TO freddie_bot_preprod_app;
DO $$
BEGIN
    IF has_database_privilege('freddie_bot_prod_app', 'freddie_bot_preprod', 'CONNECT')
       OR has_database_privilege('freddie_bot_preprod_app', 'freddie_bot_prod', 'CONNECT')
       OR has_database_privilege('freddie_bot_prod_app', 'freddie_bot_prod', 'CREATE,TEMP')
       OR has_database_privilege('freddie_bot_preprod_app', 'freddie_bot_preprod', 'CREATE,TEMP') THEN
        RAISE EXCEPTION 'Unexpected effective runtime privileges; check database ownership and grants';
    END IF;
END $$;
COMMIT;
