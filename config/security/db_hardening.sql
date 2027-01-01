-- Run as a privileged DBA account in production only.
-- This file creates a least-privilege app role. Integrity constraints are part of the migrations.

-- 1) Least privilege app role (replace password before execution)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sgb_app') THEN
    CREATE ROLE sgb_app LOGIN PASSWORD 'CHANGE_ME_STRONG_PASSWORD';
  END IF;
END $$;

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO sgb_app;

GRANT CONNECT ON DATABASE sgb_mvp TO sgb_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE users, books, loans, reservations, fines, refresh_tokens TO sgb_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO sgb_app;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO sgb_app;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
GRANT USAGE, SELECT ON SEQUENCES TO sgb_app;

-- 2) Recommended production DB settings (execute by DBA if allowed)
-- ALTER SYSTEM SET ssl = 'on';
-- ALTER SYSTEM SET ssl_min_protocol_version = 'TLSv1.2';
-- SELECT pg_reload_conf();
