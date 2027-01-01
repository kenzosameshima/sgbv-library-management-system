import crypto from "crypto";
import { env } from "../config/env";
import { logger } from "../config/logger";
import { PoolClientLike, withTransaction } from "../config/db";
import { User } from "../models/types";
import {
  deleteSession,
  lockRefreshToken,
  markRefreshTokenReplaced,
  saveRefreshToken
} from "../repositories/tokenRepository";
import { findUserById } from "../repositories/userRepository";
import { MS_PER_DAY, REFRESH_REUSE_GRACE_MS, SESSION_MAX_DAYS } from "../utils/constants";
import { signAccessToken, signRefreshToken, verifyRefreshToken } from "../utils/jwt";

export interface SessionTokens {
  accessToken: string;
  refreshToken: string;
  refreshTtlMs: number;
}

export async function startSession(user: User): Promise<SessionTokens> {
  const sessionExpiresAt = new Date(Date.now() + SESSION_MAX_DAYS * MS_PER_DAY);
  return withTransaction((client) => issueTokens(client, user, crypto.randomUUID(), sessionExpiresAt));
}

/**
 * Swaps a refresh token for a new pair, reading the user again so role changes apply.
 * Returns null when the token is not usable. Using a token that was already replaced means somebody else may
 * have a copy, so the whole session ends, except just after the swap, when it is most likely a parallel request.
 */
export async function refreshSession(refreshToken: string): Promise<SessionTokens | null> {
  const claimedUserId = readUserId(refreshToken);
  if (!claimedUserId) {
    return null;
  }

  return withTransaction(async (client) => {
    const stored = await lockRefreshToken(client, refreshToken);
    if (!stored || stored.user_id !== claimedUserId) {
      return null;
    }

    if (stored.replaced_at) {
      if (Date.now() - new Date(stored.replaced_at).getTime() > REFRESH_REUSE_GRACE_MS) {
        logger.warn({ userId: stored.user_id }, "Replaced refresh token used again; session ended");
        await deleteSession(client, stored.session_id);
      }
      return null;
    }

    const user = await findUserById(stored.user_id, client);
    if (!user) {
      return null;
    }

    await markRefreshTokenReplaced(client, refreshToken);
    return issueTokens(client, user, stored.session_id, new Date(stored.session_expires_at));
  });
}

export async function endSession(refreshToken: string): Promise<void> {
  await withTransaction(async (client) => {
    const stored = await lockRefreshToken(client, refreshToken);
    if (stored) {
      await deleteSession(client, stored.session_id);
    }
  });
}

function readUserId(refreshToken: string): string | null {
  try {
    return verifyRefreshToken(refreshToken).id;
  } catch {
    return null;
  }
}

async function issueTokens(
  client: PoolClientLike,
  user: User,
  sessionId: string,
  sessionExpiresAt: Date
): Promise<SessionTokens> {
  const refreshToken = signRefreshToken(user);
  const refreshTtlMs = Math.min(env.jwtRefreshExpiresInDays * MS_PER_DAY, sessionExpiresAt.getTime() - Date.now());

  await saveRefreshToken(client, {
    userId: user.id,
    token: refreshToken,
    expiresAt: new Date(Date.now() + refreshTtlMs),
    sessionId,
    sessionExpiresAt
  });

  return { accessToken: signAccessToken(user), refreshToken, refreshTtlMs };
}
