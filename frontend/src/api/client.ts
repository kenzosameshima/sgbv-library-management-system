import { CSRF_COOKIE_NAME, LAST_REFRESH_KEY } from "../constants";

const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "/api/v1";

/** A 401 from these is an answer, not an expired access token. */
const NO_REFRESH_PATHS = ["/auth/login", "/auth/refresh", "/auth/logout"];

function getCookie(name: string): string | null {
  const cookie = document.cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`));

  if (!cookie) {
    return null;
  }

  return decodeURIComponent(cookie.split("=").slice(1).join("="));
}

export class ApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

interface RequestOptions extends RequestInit {
  token?: string | null;
}

let onSessionExpired: () => void = () => undefined;

/** Registers what to do when the session is over and cannot be refreshed. */
export function setSessionExpiredHandler(handler: () => void): void {
  onSessionExpired = handler;
}

function send(path: string, options: RequestOptions): Promise<Response> {
  const headers = new Headers(options.headers ?? {});
  if (!(options.body instanceof FormData)) {
    headers.set("Content-Type", "application/json");
  }

  if (options.token) {
    headers.set("Authorization", `Bearer ${options.token}`);
  }

  const method = (options.method ?? "GET").toUpperCase();
  if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
    const csrfToken = getCookie(CSRF_COOKIE_NAME);
    if (csrfToken) {
      headers.set("X-CSRF-Token", csrfToken);
    }
  }

  return fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
    credentials: "include"
  });
}

type RefreshResult = "refreshed" | "expired" | "unavailable";

async function refreshSession(): Promise<RefreshResult> {
  const startedAt = Date.now();

  const run = async (): Promise<RefreshResult> => {
    // Another tab may have refreshed the shared cookies while this one waited for the lock.
    if (Number(localStorage.getItem(LAST_REFRESH_KEY)) >= startedAt) {
      return "refreshed";
    }
    if (!getCookie(CSRF_COOKIE_NAME)) {
      return "expired";
    }

    const response = await send("/auth/refresh", { method: "POST", body: "{}" });
    if (response.ok) {
      localStorage.setItem(LAST_REFRESH_KEY, String(Date.now()));
      return "refreshed";
    }
    return response.status === 401 || response.status === 403 ? "expired" : "unavailable";
  };

  // A refresh token works once, so tabs must take turns. Web Locks needs a secure context (HTTPS or localhost).
  return navigator.locks ? navigator.locks.request("sgb_refresh", run) : run();
}

let pendingRefresh: Promise<RefreshResult> | null = null;

/** Requests that fail together share one refresh. */
function refreshOnce(): Promise<RefreshResult> {
  pendingRefresh ??= refreshSession().finally(() => {
    pendingRefresh = null;
  });
  return pendingRefresh;
}

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  let response = await send(path, options);

  if (response.status === 401 && !NO_REFRESH_PATHS.includes(path)) {
    const result = await refreshOnce();
    if (result === "unavailable") {
      throw new ApiError(503, "Could not renew your session. Try again in a moment.");
    }
    if (result === "refreshed") {
      response = await send(path, options);
    }
    if (response.status === 401) {
      onSessionExpired();
    }
  }

  if (!response.ok) {
    let message = "Unexpected error";
    try {
      const errorBody = (await response.json()) as { message?: string };
      message = errorBody.message ?? message;
    } catch {
      message = response.statusText || message;
    }

    throw new ApiError(response.status, message);
  }

  if (response.status === 204) {
    return {} as T;
  }

  return (await response.json()) as T;
}
