-- Rules that used to live only in config/security/db_hardening.sql, so some databases already have them.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM loans WHERE status = 'ACTIVE' GROUP BY user_id, book_id HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Some users have more than one active loan of the same book. Return the extra loans, then run the migrations again.';
  END IF;
END $$;

-- Duplicates left by simultaneous requests: keep the hold if there is one, otherwise the oldest request.
UPDATE reservations SET status = 'EXPIRED'
WHERE id IN (
  SELECT id FROM (
    SELECT id, ROW_NUMBER() OVER (
      PARTITION BY user_id, book_id ORDER BY (status = 'AVAILABLE') DESC, created_at, id
    ) AS position
    FROM reservations
    WHERE status IN ('QUEUED', 'AVAILABLE')
  ) AS open_reservations
  WHERE position > 1
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_loans_user_book_active
  ON loans(user_id, book_id) WHERE status = 'ACTIVE';

CREATE UNIQUE INDEX IF NOT EXISTS ux_reservations_user_book_queued
  ON reservations(user_id, book_id) WHERE status IN ('QUEUED', 'AVAILABLE');

ALTER TABLE books DROP CONSTRAINT IF EXISTS books_available_not_greater_than_total;
ALTER TABLE books ADD CONSTRAINT books_available_not_greater_than_total CHECK (available_copies <= total_copies);

ALTER TABLE loans DROP CONSTRAINT IF EXISTS loans_return_after_loan_date;
ALTER TABLE loans ADD CONSTRAINT loans_return_after_loan_date CHECK (return_date IS NULL OR return_date >= loan_date);

ALTER TABLE loans DROP CONSTRAINT IF EXISTS loans_due_after_loan_date;
ALTER TABLE loans ADD CONSTRAINT loans_due_after_loan_date CHECK (due_date >= loan_date);

-- A session is the chain of refresh tokens that started at one sign-in. Replaced tokens are kept until they
-- expire, so that using one again can be recognised. Existing tokens each become a session of their own.
ALTER TABLE refresh_tokens
  ADD COLUMN session_id UUID NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN session_expires_at TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '30 days',
  ADD COLUMN replaced_at TIMESTAMPTZ;

CREATE INDEX idx_refresh_tokens_session ON refresh_tokens(session_id);
CREATE INDEX idx_refresh_tokens_expires ON refresh_tokens(expires_at);
