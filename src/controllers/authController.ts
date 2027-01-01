import bcrypt from "bcrypt";
import { Request, Response, NextFunction } from "express";
import { HttpError } from "../utils/httpError";
import { findUserByEmail, findUserById } from "../repositories/userRepository";
import { deleteExpiredRefreshTokens } from "../repositories/tokenRepository";
import { endSession, refreshSession, SessionTokens, startSession } from "../services/sessionService";
import { User } from "../models/types";
import { env } from "../config/env";
import { loginSchema, refreshSchema } from "../schemas/auth";
import { clearCsrfCookie, issueCsrfCookie } from "../middlewares/csrf";
import { ACCESS_COOKIE_MAX_AGE_MS } from "../utils/constants";

function authCookieOptions(maxAgeMs: number) {
  return {
    httpOnly: true,
    secure: env.nodeEnv === "production",
    sameSite: "strict" as const,
    domain: env.authCookieDomain,
    path: "/",
    maxAge: maxAgeMs
  };
}

function publicUser({ id, name, email, role }: User) {
  return { id, name, email, role };
}

function readRefreshToken(req: Request): string | undefined {
  const fromBody: unknown = req.body?.refreshToken;
  if (typeof fromBody === "string") {
    return fromBody;
  }

  const fromCookie: unknown = req.cookies?.[env.refreshCookieName];
  return typeof fromCookie === "string" ? fromCookie : undefined;
}

function setSessionCookies(res: Response, tokens: SessionTokens): string {
  res.cookie(env.accessCookieName, tokens.accessToken, authCookieOptions(ACCESS_COOKIE_MAX_AGE_MS));
  res.cookie(env.refreshCookieName, tokens.refreshToken, authCookieOptions(tokens.refreshTtlMs));

  return issueCsrfCookie(res, tokens.refreshTtlMs);
}

function clearSessionCookies(res: Response): void {
  const clearOptions = authCookieOptions(0);
  res.clearCookie(env.accessCookieName, clearOptions);
  res.clearCookie(env.refreshCookieName, clearOptions);
  clearCsrfCookie(res);
}

export async function login(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    await deleteExpiredRefreshTokens();
    const { email, password } = loginSchema.parse(req.body);
    const user = await findUserByEmail(email);

    if (!user) {
      throw new HttpError(401, "Invalid credentials");
    }

    const validPassword = await bcrypt.compare(password, user.password_hash);
    if (!validPassword) {
      throw new HttpError(401, "Invalid credentials");
    }

    const csrfToken = setSessionCookies(res, await startSession(user));

    res.status(200).json({ csrfToken, user: publicUser(user) });
  } catch (error) {
    next(error);
  }
}

export async function refresh(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const refreshToken = readRefreshToken(req);
    if (!refreshToken) {
      throw new HttpError(401, "Invalid or expired refresh token");
    }

    refreshSchema.parse({ refreshToken });

    const tokens = await refreshSession(refreshToken);
    if (!tokens) {
      throw new HttpError(401, "Invalid or expired refresh token");
    }

    const csrfToken = setSessionCookies(res, tokens);

    res.status(200).json({ csrfToken });
  } catch (error) {
    next(error);
  }
}

export async function logout(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const refreshToken = readRefreshToken(req);
    if (refreshToken) {
      await endSession(refreshToken);
    }

    clearSessionCookies(res);
    res.status(204).send();
  } catch (error) {
    next(error);
  }
}

export async function me(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = req.user && (await findUserById(req.user.id));
    if (!user) {
      throw new HttpError(401, "Not authenticated");
    }

    res.status(200).json({ user: publicUser(user) });
  } catch (error) {
    next(error);
  }
}
