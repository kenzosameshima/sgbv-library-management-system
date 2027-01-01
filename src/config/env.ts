import dotenv from "dotenv";
import {
  DEFAULT_ACCESS_COOKIE_NAME,
  DEFAULT_CSRF_COOKIE_NAME,
  DEFAULT_REFRESH_COOKIE_NAME
} from "../utils/constants";

dotenv.config();

function requireEnv(key: string): string {
  const value = process.env[key];
  if (!value) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
}

const MIN_PRODUCTION_SECRET_LENGTH = 32;

// Values published in .env.example and docker-compose.yml, current and past: anyone can read them.
const PUBLISHED_SECRET_PLACEHOLDERS = new Set([
  "change-this-access-secret",
  "change-this-refresh-secret",
  "local-access-secret-change-me",
  "local-refresh-secret-change-me"
]);

const SECRET_FIX_HINT =
  `Generate one with: node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`;

// Error messages name the variable but never the value, so they are safe to log.
export function assertJwtSecrets(nodeEnv: string, accessSecret: string, refreshSecret: string): void {
  if (accessSecret === refreshSecret) {
    throw new Error(`JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must differ. ${SECRET_FIX_HINT}`);
  }
  // Only production is strict so local development works with the .env.example values.
  if (nodeEnv !== "production") {
    return;
  }
  for (const [name, secret] of [
    ["JWT_ACCESS_SECRET", accessSecret],
    ["JWT_REFRESH_SECRET", refreshSecret]
  ]) {
    if (PUBLISHED_SECRET_PLACEHOLDERS.has(secret)) {
      throw new Error(`${name} is a placeholder published in this repository. ${SECRET_FIX_HINT}`);
    }
    if (secret.length < MIN_PRODUCTION_SECRET_LENGTH) {
      throw new Error(
        `${name} must be at least ${MIN_PRODUCTION_SECRET_LENGTH} characters in production. ${SECRET_FIX_HINT}`
      );
    }
  }
}

const DEFAULT_PORT = 3000;
const DEFAULT_CORS_ORIGINS = "http://localhost:5173,http://localhost:5174";
const DEFAULT_ACCESS_TOKEN_TTL = "15m";
const DEFAULT_REFRESH_TOKEN_TTL = "7d";
const DEFAULT_REFRESH_TOKEN_DAYS = 7;

const nodeEnv = process.env.NODE_ENV ?? "development";
const jwtAccessSecret = requireEnv("JWT_ACCESS_SECRET");
const jwtRefreshSecret = requireEnv("JWT_REFRESH_SECRET");
assertJwtSecrets(nodeEnv, jwtAccessSecret, jwtRefreshSecret);

export const env = {
  port: Number(process.env.PORT ?? DEFAULT_PORT),
  nodeEnv,
  databaseUrl: requireEnv("DATABASE_URL"),
  databaseSsl: (process.env.DATABASE_SSL ?? "false").toLowerCase() === "true",
  corsAllowedOrigins: (process.env.CORS_ALLOWED_ORIGINS ?? DEFAULT_CORS_ORIGINS)
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
  accessCookieName: process.env.AUTH_ACCESS_COOKIE_NAME ?? DEFAULT_ACCESS_COOKIE_NAME,
  refreshCookieName: process.env.AUTH_REFRESH_COOKIE_NAME ?? DEFAULT_REFRESH_COOKIE_NAME,
  csrfCookieName: process.env.AUTH_CSRF_COOKIE_NAME ?? DEFAULT_CSRF_COOKIE_NAME,
  authCookieDomain: process.env.AUTH_COOKIE_DOMAIN ?? undefined,
  jwtAccessSecret,
  jwtRefreshSecret,
  jwtAccessExpiresIn: process.env.JWT_ACCESS_EXPIRES_IN ?? DEFAULT_ACCESS_TOKEN_TTL,
  jwtRefreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN ?? DEFAULT_REFRESH_TOKEN_TTL,
  jwtRefreshExpiresInDays: Number(process.env.JWT_REFRESH_EXPIRES_IN_DAYS ?? DEFAULT_REFRESH_TOKEN_DAYS)
};
