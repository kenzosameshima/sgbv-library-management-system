export const MS_PER_MINUTE = 60 * 1000;
export const MS_PER_HOUR = 60 * MS_PER_MINUTE;
export const MS_PER_DAY = 24 * MS_PER_HOUR;

// Circulation rules
export const MAX_ACTIVE_LOANS = 5;
export const LOAN_DAYS = 7;
export const FINE_PER_DAY = 2;
export const RESERVATION_EXPIRATION_HOURS = 48;

// Credentials
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 255;
export const BCRYPT_SALT_ROUNDS = 10;
export const ACCESS_COOKIE_MAX_AGE_MS = 15 * MS_PER_MINUTE;
export const SESSION_MAX_DAYS = 30; // sign in again after this, however active the session is
export const REFRESH_REUSE_GRACE_MS = 30 * 1000;

// Default cookie names (overridable through AUTH_*_COOKIE_NAME)
export const DEFAULT_ACCESS_COOKIE_NAME = "sgb_at";
export const DEFAULT_REFRESH_COOKIE_NAME = "sgb_rt";
export const DEFAULT_CSRF_COOKIE_NAME = "sgb_csrf";

// Database
export const DB_CONNECTION_TIMEOUT_MS = 5 * 1000;
export const PG_INT_MAX = 2147483647; // largest value of a PostgreSQL INT column

// PostgreSQL SQLSTATE codes the error handler maps to client errors
export const PG_UNIQUE_VIOLATION = "23505";
export const PG_FOREIGN_KEY_VIOLATION = "23503";
export const PG_INVALID_TEXT_REPRESENTATION = "22P02";
export const PG_STRING_DATA_RIGHT_TRUNCATION = "22001";
export const PG_NUMERIC_VALUE_OUT_OF_RANGE = "22003";
export const PG_ADMIN_SHUTDOWN = "57P01";
export const PG_CANNOT_CONNECT_NOW = "57P03";
export const PG_CONNECTION_EXCEPTION_CLASS = "08";

// Process lifecycle
export const SHUTDOWN_TIMEOUT_MS = 10 * 1000;

// HTTP hardening
export const MAX_REQUEST_BODY_BYTES = 1024 * 1024;
export const HSTS_MAX_AGE_SECONDS = 365 * 24 * 60 * 60;
export const CORS_PREFLIGHT_MAX_AGE_SECONDS = 24 * 60 * 60;

export const RATE_LIMITS = {
  login: { windowMs: 15 * MS_PER_MINUTE, limit: 10 },
  userCreation: { windowMs: MS_PER_HOUR, limit: 5 },
  refreshToken: { windowMs: MS_PER_HOUR, limit: 30 },
  generalWrite: { windowMs: 15 * MS_PER_MINUTE, limit: 100 },
  sensitiveOperation: { windowMs: MS_PER_HOUR, limit: 20 }
} as const;

// Security monitoring: warn when one client keeps hitting the same rejected endpoint
export const SUSPICIOUS_STATUS_CODES: readonly number[] = [401, 403, 429];
export const SUSPICIOUS_WINDOW_MS = 10 * MS_PER_MINUTE;
export const SUSPICIOUS_ALERT_THRESHOLD = 20;
