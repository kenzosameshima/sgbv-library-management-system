import crypto from "crypto";
import { PoolClientLike, query } from "../config/db";

export interface StoredRefreshToken {
  user_id: string;
  session_id: string;
  session_expires_at: Date;
  replaced_at: Date | null;
}

function hashToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

export async function saveRefreshToken(
  client: PoolClientLike,
  data: { userId: string; token: string; expiresAt: Date; sessionId: string; sessionExpiresAt: Date }
): Promise<void> {
  await client.query(
    `INSERT INTO refresh_tokens (user_id, token, expires_at, session_id, session_expires_at)
     VALUES ($1, $2, $3, $4, $5)`,
    [data.userId, hashToken(data.token), data.expiresAt, data.sessionId, data.sessionExpiresAt]
  );
}

/** Finds an unexpired token, replaced or not, and locks it so that simultaneous refreshes take turns. */
export async function lockRefreshToken(client: PoolClientLike, token: string): Promise<StoredRefreshToken | null> {
  const { rows } = await client.query<StoredRefreshToken>(
    `SELECT user_id, session_id, session_expires_at, replaced_at FROM refresh_tokens
     WHERE token = $1 AND expires_at > NOW() AND session_expires_at > NOW()
     FOR UPDATE`,
    [hashToken(token)]
  );
  return rows[0] ?? null;
}

export async function markRefreshTokenReplaced(client: PoolClientLike, token: string): Promise<void> {
  await client.query("UPDATE refresh_tokens SET replaced_at = NOW() WHERE token = $1", [hashToken(token)]);
}

export async function deleteSession(client: PoolClientLike, sessionId: string): Promise<void> {
  await client.query("DELETE FROM refresh_tokens WHERE session_id = $1", [sessionId]);
}

export async function deleteSessionOfToken(token: string): Promise<void> {
  await query(
    "DELETE FROM refresh_tokens WHERE session_id = (SELECT session_id FROM refresh_tokens WHERE token = $1)",
    [hashToken(token)]
  );
}

export async function deleteExpiredRefreshTokens(): Promise<void> {
  await query("DELETE FROM refresh_tokens WHERE expires_at <= NOW()");
}
