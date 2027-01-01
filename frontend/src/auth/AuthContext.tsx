import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { toast } from "react-toastify";
import { ApiError, apiRequest, setSessionExpiredHandler } from "../api/client";
import { LOCAL_RESERVATIONS_KEY } from "../constants";
import type { AuthUser } from "../types";
import { AuthContext } from "./useAuth";

interface LoginResponse {
  csrfToken: string;
  user: AuthUser;
}

interface MeResponse {
  user: AuthUser;
}

const SESSION_KEY = "sgb_session";
const USER_KEY = "sgb_user";

export function AuthProvider({ children }: { children: ReactNode }) {
  const [token, setToken] = useState<string | null>(localStorage.getItem(SESSION_KEY));
  const [user, setUser] = useState<AuthUser | null>(() => {
    const raw = localStorage.getItem(USER_KEY);
    return raw ? (JSON.parse(raw) as AuthUser) : null;
  });

  const clearSession = useCallback((): void => {
    setToken(null);
    setUser(null);
    localStorage.removeItem(SESSION_KEY);
    localStorage.removeItem(USER_KEY);
    // Kept per browser, so the next person to sign in here must not see it.
    localStorage.removeItem(LOCAL_RESERVATIONS_KEY);
  }, []);

  useEffect(() => {
    setSessionExpiredHandler(() => {
      // Several requests can fail together, and visitors who never signed in need no message.
      if (localStorage.getItem(USER_KEY)) {
        toast.info("Your session expired. Sign in again.", { toastId: "session-expired" });
      }
      clearSession();
    });

    void (async () => {
      try {
        const data = await apiRequest<MeResponse>("/auth/me");
        setUser(data.user);
        setToken("cookie-session");
        localStorage.setItem(SESSION_KEY, "cookie-session");
        localStorage.setItem(USER_KEY, JSON.stringify(data.user));
      } catch (error) {
        // A network or server failure says nothing about the session, so keep the user signed in.
        if (error instanceof ApiError && error.status === 401) {
          clearSession();
        }
      }
    })();
  }, [clearSession]);

  async function login(email: string, password: string): Promise<void> {
    const data = await apiRequest<LoginResponse>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password })
    });

    setToken("cookie-session");
    setUser(data.user);
    localStorage.setItem(SESSION_KEY, "cookie-session");
    localStorage.setItem(USER_KEY, JSON.stringify(data.user));
  }

  const logout = useCallback((): void => {
    apiRequest("/auth/logout", {
      method: "POST",
      body: JSON.stringify({})
    }).catch(() => {
      toast.error("The server did not confirm the sign-out. On a shared computer, sign in and log out again.");
    });

    clearSession();
  }, [clearSession]);

  const value = useMemo(
    () => ({ user, token, login, logout }),
    [user, token, logout]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
