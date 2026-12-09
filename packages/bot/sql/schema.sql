BEGIN;

CREATE SCHEMA freddie_bot;

CREATE TABLE freddie_bot.reminders (
    id text PRIMARY KEY,
    expiration_ms bigint NOT NULL CHECK (expiration_ms BETWEEN 0 AND 9007199254740991),
    channel_id text NOT NULL,
    message text NOT NULL
);
CREATE INDEX reminders_expiration_idx ON freddie_bot.reminders (expiration_ms);

CREATE TABLE freddie_bot.boss_timers (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL,
    channel_id text NOT NULL,
    channel integer NOT NULL CHECK (channel > 0),
    expiration_ms bigint NOT NULL CHECK (expiration_ms BETWEEN 0 AND 9007199254740991),
    reminder_sent boolean NOT NULL DEFAULT false,
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX boss_timers_channel_name_idx ON freddie_bot.boss_timers (channel_id, name);
CREATE INDEX boss_timers_updated_at_idx ON freddie_bot.boss_timers (updated_at);

CREATE TABLE freddie_bot.custom_commands (
    server_id text NOT NULL,
    command_name text NOT NULL,
    response text NOT NULL,
    PRIMARY KEY (server_id, command_name)
);

COMMIT;
