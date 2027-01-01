import http from "node:http";
import type { AddressInfo } from "node:net";
import { PGlite } from "@electric-sql/pglite";
import bcrypt from "bcrypt";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = new PGlite();

vi.mock("../../src/config/db", () => ({
  query: async (text: string, params: unknown[] = []) => (await db.query(text, params)).rows,
  withTransaction: <T>(callback: (client: unknown) => Promise<T>) =>
    db.transaction((tx) => callback({ query: async (text: string, params: unknown[] = []) => tx.query(text, params) }))
}));

import app from "../../src/app";
import { logger } from "../../src/config/logger";
import { signAccessToken } from "../../src/utils/jwt";
import { MAX_REQUEST_BODY_BYTES, RATE_LIMITS } from "../../src/utils/constants";
import { loadSchema } from "../helpers/schema";

const schema = loadSchema();
const PASSWORD = "correct-horse-battery";
const CSRF = "csrf-token-for-tests";

type Role = "USER" | "ADMIN";
interface Account {
  id: string;
  email: string;
  role: Role;
}

let seq = 0;

async function seedUser(role: Role = "USER"): Promise<Account> {
  seq += 1;
  const email = `person${seq}@example.com`;
  const { rows } = await db.query<{ id: string }>(
    "INSERT INTO users (name, email, password_hash, role) VALUES ($1, $2, $3, $4) RETURNING id",
    [`Person ${seq}`, email, await bcrypt.hash(PASSWORD, 4), role]
  );
  return { id: rows[0].id, email, role };
}

async function seedBook(totalCopies = 1, availableCopies = totalCopies): Promise<string> {
  seq += 1;
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO books (title, author, category, isbn, total_copies, available_copies)
     VALUES ('Book', 'Author', 'Cat', $1, $2, $3) RETURNING id`,
    [`isbn-${seq}`, totalCopies, availableCopies]
  );
  return rows[0].id;
}

/** Authenticated, CSRF-protected request builder. */
function as(account: Account) {
  const token = signAccessToken(account);
  return {
    post: (path: string) =>
      request(app).post(path).set("Authorization", `Bearer ${token}`).set("Cookie", `sgb_csrf=${CSRF}`).set("X-CSRF-Token", CSRF),
    put: (path: string) =>
      request(app).put(path).set("Authorization", `Bearer ${token}`).set("Cookie", `sgb_csrf=${CSRF}`).set("X-CSRF-Token", CSRF),
    delete: (path: string) =>
      request(app).delete(path).set("Authorization", `Bearer ${token}`).set("Cookie", `sgb_csrf=${CSRF}`).set("X-CSRF-Token", CSRF),
    get: (path: string) => request(app).get(path).set("Authorization", `Bearer ${token}`)
  };
}

function cookieValue(setCookie: string[] | undefined, name: string): string {
  const header = (setCookie ?? []).find((c) => c.startsWith(`${name}=`));
  return header?.split(";")[0].slice(name.length + 1) ?? "";
}

function login(email: string, password = PASSWORD) {
  return request(app).post("/api/v1/auth/login").set("X-Bypass-Rate-Limit", "true").send({ email, password });
}

async function session(account: Account) {
  const cookies = (await login(account.email)).headers["set-cookie"] as unknown as string[];
  const csrf = cookieValue(cookies, "sgb_csrf");
  return {
    cookies,
    refreshToken: cookieValue(cookies, "sgb_rt"),
    post: (path: string) => request(app).post(path).set("Cookie", `sgb_csrf=${csrf}`).set("X-CSRF-Token", csrf)
  };
}

beforeEach(async () => {
  await db.exec("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  await db.exec(schema);
});

describe("health", () => {
  it("answers without authentication when the database is reachable", async () => {
    const res = await request(app).get("/health");

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
  });

  it("reports 503 and hides the cause when the database is down", async () => {
    vi.spyOn(db, "query").mockRejectedValueOnce(new Error("connect ECONNREFUSED 10.0.0.5:5432"));

    const res = await request(app).get("/health");

    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: "unavailable" });
  });
});

describe("CSRF protection", () => {
  it("rejects a state-changing request with no CSRF token", async () => {
    const user = await seedUser();

    const res = await request(app)
      .post("/api/v1/loans")
      .set("Authorization", `Bearer ${signAccessToken(user)}`)
      .send({ bookId: await seedBook() });

    expect(res.status).toBe(403);
    expect(res.body.code).toBe("CSRF_INVALID");
  });

  it("rejects a header that does not match the cookie", async () => {
    const user = await seedUser();

    const res = await request(app)
      .post("/api/v1/loans")
      .set("Authorization", `Bearer ${signAccessToken(user)}`)
      .set("Cookie", `sgb_csrf=${CSRF}`)
      .set("X-CSRF-Token", "something-else")
      .send({ bookId: await seedBook() });

    expect(res.status).toBe(403);
  });

  it("does not require a token for reads", async () => {
    const res = await request(app).get("/api/v1/books");

    expect(res.status).toBe(200);
  });
});

describe("authentication", () => {
  it("rejects a request without credentials", async () => {
    const res = await request(app).get("/api/v1/auth/me");

    expect(res.status).toBe(401);
  });

  it("rejects a malformed token", async () => {
    const res = await request(app).get("/api/v1/auth/me").set("Authorization", "Bearer not-a-jwt");

    expect(res.status).toBe(401);
  });

  it("rejects a wrong password and an unknown email the same way", async () => {
    const user = await seedUser();

    const wrongPassword = await login(user.email, "wrong-password");
    const unknownEmail = await login("nobody@example.com");

    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    expect(wrongPassword.body.message).toBe(unknownEmail.body.message);
  });

  it("logs in with HttpOnly session cookies and identifies the user", async () => {
    const user = await seedUser();

    const res = await login(user.email);

    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ id: user.id, email: user.email, role: "USER" });
    expect(res.body.user).not.toHaveProperty("password_hash");
    const cookies = res.headers["set-cookie"] as unknown as string[];
    expect(cookies.find((c) => c.startsWith("sgb_at="))).toContain("HttpOnly");
    expect(cookies.find((c) => c.startsWith("sgb_rt="))).toContain("HttpOnly");

    const me = await request(app).get("/api/v1/auth/me").set("Cookie", `sgb_at=${cookieValue(cookies, "sgb_at")}`);
    expect(me.status).toBe(200);
    expect(me.body.user).toMatchObject({ id: user.id });
  });

  it("rotates the refresh token and refuses to accept the old one again", async () => {
    const s = await session(await seedUser());

    const first = await s.post("/api/v1/auth/refresh").send({ refreshToken: s.refreshToken });
    const replay = await s.post("/api/v1/auth/refresh").send({ refreshToken: s.refreshToken });

    expect(first.status).toBe(200);
    expect(replay.status).toBe(401);
  });

  it("revokes the refresh token on logout", async () => {
    const s = await session(await seedUser());

    const out = await s.post("/api/v1/auth/logout").send({ refreshToken: s.refreshToken });
    const after = await s.post("/api/v1/auth/refresh").send({ refreshToken: s.refreshToken });

    expect(out.status).toBe(204);
    expect(after.status).toBe(401);
  });

  it("identifies the user by name, so the UI can show it after a reload", async () => {
    const user = await seedUser();

    const me = await as(user).get("/api/v1/auth/me");

    expect(me.body.user).toEqual({ id: user.id, name: expect.stringMatching(/^Person/), email: user.email, role: "USER" });
  });

  it("keeps the CSRF cookie for as long as the refresh cookie", async () => {
    const { cookies } = await session(await seedUser());
    const maxAge = (name: string) => /Max-Age=(\d+)/.exec(cookies.find((c) => c.startsWith(`${name}=`)) ?? "")?.[1];

    expect(maxAge("sgb_csrf")).toBeDefined();
    expect(maxAge("sgb_csrf")).toBe(maxAge("sgb_rt"));
  });

  describe("refreshing a session", () => {
    type Session = Awaited<ReturnType<typeof session>>;
    const refresh = (s: Session, refreshToken: string) => s.post("/api/v1/auth/refresh").send({ refreshToken });
    const nextToken = (res: request.Response) => cookieValue(res.headers["set-cookie"] as unknown as string[], "sgb_rt");

    it("applies a role change made since the last sign-in", async () => {
      const admin = await seedUser("ADMIN");
      const s = await session(admin);
      await db.query("UPDATE users SET role = 'USER' WHERE id = $1", [admin.id]);

      const res = await refresh(s, s.refreshToken);

      const accessToken = cookieValue(res.headers["set-cookie"] as unknown as string[], "sgb_at");
      const report = await request(app)
        .get(`/api/v1/loans/history/${(await seedUser()).id}`)
        .set("Authorization", `Bearer ${accessToken}`);
      expect(report.status).toBe(403);
    });

    it("lets only one of several simultaneous refreshes through and keeps that session alive", async () => {
      const s = await session(await seedUser());

      const results = await Promise.all([1, 2, 3].map(() => refresh(s, s.refreshToken)));

      expect(results.map((r) => r.status).sort()).toEqual([200, 401, 401]);
      const winner = results.find((r) => r.status === 200)!;
      expect((await refresh(s, nextToken(winner))).status).toBe(200);
    });

    it("ends the whole session when a replaced token is used again later", async () => {
      const s = await session(await seedUser());
      const current = nextToken(await refresh(s, s.refreshToken));
      await db.query("UPDATE refresh_tokens SET replaced_at = replaced_at - INTERVAL '5 minutes'");

      const reuse = await refresh(s, s.refreshToken);

      expect(reuse.status).toBe(401);
      expect((await refresh(s, current)).status).toBe(401);
    });

    it("leaves the user's other sessions alone when one is ended", async () => {
      const user = await seedUser();
      const [stolen, other] = [await session(user), await session(user)];
      await refresh(stolen, stolen.refreshToken);
      await db.query("UPDATE refresh_tokens SET replaced_at = replaced_at - INTERVAL '5 minutes'");

      await refresh(stolen, stolen.refreshToken);

      expect((await refresh(other, other.refreshToken)).status).toBe(200);
    });

    it("stops at the maximum session age however often it was refreshed", async () => {
      const s = await session(await seedUser());
      const current = nextToken(await refresh(s, s.refreshToken));
      await db.query("UPDATE refresh_tokens SET session_expires_at = NOW() - INTERVAL '1 second'");

      expect((await refresh(s, current)).status).toBe(401);
    });

    it("does not count successful refreshes against the rate limit", async () => {
      const s = await session(await seedUser());
      let token = s.refreshToken;

      for (let i = 0; i < RATE_LIMITS.refreshToken.limit + 1; i++) {
        const res = await refresh(s, token);
        expect(res.status).toBe(200);
        token = nextToken(res);
      }
    });
  });
});

describe("books", () => {
  const book = { title: "Dom Casmurro", author: "Machado de Assis", category: "Romance", isbn: "9788535911664", totalCopies: 2 };

  it("lets an admin create a book and anyone list it", async () => {
    const admin = await seedUser("ADMIN");

    const created = await as(admin).post("/api/v1/books").send(book);
    const listed = await request(app).get("/api/v1/books");

    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ title: "Dom Casmurro", total_copies: 2, available_copies: 2 });
    expect(listed.body).toHaveLength(1);
  });

  it("forbids a regular user from creating a book", async () => {
    const user = await seedUser();

    const res = await as(user).post("/api/v1/books").send(book);

    expect(res.status).toBe(403);
  });

  it("rejects an invalid payload with a validation error", async () => {
    const admin = await seedUser("ADMIN");

    const res = await as(admin).post("/api/v1/books").send({ ...book, totalCopies: -1 });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe("VALIDATION_ERROR");
  });
});

describe("loans and returns over HTTP", () => {
  it("lends a book to the caller and ignores a userId supplied by a non-admin", async () => {
    const [caller, victim] = [await seedUser(), await seedUser()];
    const bookId = await seedBook(2);

    const res = await as(caller).post("/api/v1/loans").send({ bookId, userId: victim.id });

    expect(res.status).toBe(201);
    expect(res.body.user_id).toBe(caller.id);
  });

  it("lets an admin lend on behalf of a user", async () => {
    const [admin, user] = [await seedUser("ADMIN"), await seedUser()];
    const bookId = await seedBook(1);

    const res = await as(admin).post("/api/v1/loans").send({ bookId, userId: user.id });

    expect(res.status).toBe(201);
    expect(res.body.user_id).toBe(user.id);
  });

  it("answers 400 with a reservation hint when no copy is left", async () => {
    const user = await seedUser();
    const bookId = await seedBook(1, 0);

    const res = await as(user).post("/api/v1/loans").send({ bookId });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/reservation/i);
  });

  it("returns a loan by book and frees the copy", async () => {
    const user = await seedUser();
    const bookId = await seedBook(1);
    await as(user).post("/api/v1/loans").send({ bookId });

    const res = await as(user).post("/api/v1/returns").send({ bookId });

    expect(res.status).toBe(200);
    expect(res.body.fineAmount).toBe(0);
    const { rows } = await db.query<{ available_copies: number }>("SELECT available_copies FROM books WHERE id = $1", [bookId]);
    expect(rows[0].available_copies).toBe(1);
  });

  it("requires bookId or loanId to return", async () => {
    const user = await seedUser();

    const res = await as(user).post("/api/v1/returns").send({});

    expect(res.status).toBe(400);
  });

  it("shows loan history to its owner and to admins but not to others", async () => {
    const [owner, other, admin] = [await seedUser(), await seedUser(), await seedUser("ADMIN")];

    expect((await as(owner).get(`/api/v1/loans/history/${owner.id}`)).status).toBe(200);
    expect((await as(admin).get(`/api/v1/loans/history/${owner.id}`)).status).toBe(200);
    expect((await as(other).get(`/api/v1/loans/history/${owner.id}`)).status).toBe(403);
  });
});

describe("reservations", () => {
  it("refuses to reserve a book that is available", async () => {
    const user = await seedUser();

    const res = await as(user).post("/api/v1/reservations").send({ bookId: await seedBook(1) });

    expect(res.status).toBe(400);
  });

  it("queues a reservation for an unavailable book and rejects a duplicate", async () => {
    const user = await seedUser();
    const bookId = await seedBook(1, 0);

    const first = await as(user).post("/api/v1/reservations").send({ bookId });
    const duplicate = await as(user).post("/api/v1/reservations").send({ bookId });

    expect(first.status).toBe(201);
    expect(first.body.status).toBe("QUEUED");
    expect(duplicate.status).toBe(409);
  });

  it("answers 404 for an unknown book", async () => {
    const user = await seedUser();

    const res = await as(user).post("/api/v1/reservations").send({ bookId: "00000000-0000-4000-8000-000000000000" });

    expect(res.status).toBe(404);
  });

  it("hands a returned copy to the queue and keeps strangers from taking it", async () => {
    const [borrower, waiting, stranger] = [await seedUser(), await seedUser(), await seedUser()];
    const bookId = await seedBook(1);
    await as(borrower).post("/api/v1/loans").send({ bookId });
    await as(waiting).post("/api/v1/reservations").send({ bookId });

    await as(borrower).post("/api/v1/returns").send({ bookId });

    expect((await as(stranger).post("/api/v1/loans").send({ bookId })).status).toBe(400);
    expect((await as(waiting).post("/api/v1/loans").send({ bookId })).status).toBe(201);
  });

  it("lets a third user queue while a returned copy is held for someone else", async () => {
    const [borrower, holder, third] = [await seedUser(), await seedUser(), await seedUser()];
    const bookId = await seedBook(1);
    await as(borrower).post("/api/v1/loans").send({ bookId });
    await as(holder).post("/api/v1/reservations").send({ bookId });
    await as(borrower).post("/api/v1/returns").send({ bookId });

    const res = await as(third).post("/api/v1/reservations").send({ bookId });

    expect(res.status).toBe(201);
    expect(res.body.status).toBe("QUEUED");
  });

  it("refuses to reserve a book the user already has on loan", async () => {
    const user = await seedUser();
    const bookId = await seedBook(1);
    await as(user).post("/api/v1/loans").send({ bookId });

    const res = await as(user).post("/api/v1/reservations").send({ bookId });

    expect(res.status).toBe(409);
    expect(res.body.message).toMatch(/on loan/i);
  });

  it("answers 404 when an admin reserves for an unknown user", async () => {
    const admin = await seedUser("ADMIN");
    const bookId = await seedBook(1, 0);

    const res = await as(admin).post("/api/v1/reservations").send({ bookId, userId: "00000000-0000-4000-8000-000000000000" });

    expect(res.status).toBe(404);
  });

  it("accepts only one of several simultaneous reservations by the same user", async () => {
    const user = await seedUser();
    const bookId = await seedBook(1, 0);

    const results = await Promise.all([1, 2, 3, 4].map(() => as(user).post("/api/v1/reservations").send({ bookId })));

    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409]);
  });

  it("offers copies added to a book to the first users in the queue", async () => {
    const [admin, borrower, first, second, third] = [
      await seedUser("ADMIN"), await seedUser(), await seedUser(), await seedUser(), await seedUser()
    ];
    const bookId = await seedBook(1);
    await as(borrower).post("/api/v1/loans").send({ bookId });
    for (const user of [first, second, third]) {
      await as(user).post("/api/v1/reservations").send({ bookId });
    }

    const updated = await as(admin)
      .put(`/api/v1/books/${bookId}`)
      .send({ title: "Book", author: "Author", category: "Cat", isbn: "9788535911664", totalCopies: 3 });

    expect(updated.status).toBe(200);
    const { rows } = await db.query<{ user_id: string }>(
      "SELECT user_id FROM reservations WHERE book_id = $1 AND status = 'AVAILABLE' AND expires_at > NOW()",
      [bookId]
    );
    expect(rows.map((r) => r.user_id).sort()).toEqual([first.id, second.id].sort());
  });
});

describe("fines", () => {
  async function userWithOverdueReturn() {
    const user = await seedUser();
    const bookId = await seedBook(1);
    const loan = await as(user).post("/api/v1/loans").send({ bookId });
    await db.query("UPDATE loans SET loan_date = NOW() - INTERVAL '8 days', due_date = NOW() - INTERVAL '36 hours' WHERE id = $1", [loan.body.id]);
    await as(user).post("/api/v1/returns").send({ bookId });
    return user;
  }

  it("lists fine amounts as numbers", async () => {
    const user = await userWithOverdueReturn();

    const res = await as(user).get(`/api/v1/users/${user.id}/fines`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(1);
    expect(typeof res.body[0].amount).toBe("number");
    expect(res.body[0].amount).toBe(4);
  });

  it("lets an admin settle a fine, which unblocks new loans", async () => {
    const [user, admin] = [await userWithOverdueReturn(), await seedUser("ADMIN")];
    const otherBook = await seedBook(1);
    expect((await as(user).post("/api/v1/loans").send({ bookId: otherBook })).status).toBe(400);
    const [fine] = (await as(user).get(`/api/v1/users/${user.id}/fines`)).body;

    const paid = await as(admin).post("/api/v1/users/fines/pay").send({ fineId: fine.id });
    const again = await as(admin).post("/api/v1/users/fines/pay").send({ fineId: fine.id });

    expect(paid.status).toBe(200);
    expect(paid.body).toMatchObject({ paid: true, amount: 4 });
    expect(again.status).toBe(404);
    expect((await as(user).post("/api/v1/loans").send({ bookId: otherBook })).status).toBe(201);
  });

  it("forbids a regular user from paying fines or reading someone else's", async () => {
    const [user, other] = [await userWithOverdueReturn(), await seedUser()];

    expect((await as(other).get(`/api/v1/users/${user.id}/fines`)).status).toBe(403);
    expect((await as(user).post("/api/v1/users/fines/pay").send({ fineId: "00000000-0000-4000-8000-000000000000" })).status).toBe(403);
  });
});

describe("client mistakes and infrastructure failures", () => {
  const book = { title: "Dom Casmurro", author: "Machado de Assis", category: "Romance", isbn: "9788535911664", totalCopies: 2 };
  const SQL_LEAKS = /relation|constraint|violates|duplicate key|books_|sql|ECONN|10\.0\.0\.5/i;

  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** Every error body keeps the same shape and never carries driver text. */
  function expectSafeBody(body: Record<string, unknown>, code?: string) {
    expect(Object.keys(body).sort()).toEqual(["code", "message", "timestamp"]);
    expect(JSON.stringify(body)).not.toMatch(SQL_LEAKS);
    if (code) {
      expect(body.code).toBe(code);
    }
  }

  /** Makes the next database call fail the way the pg driver reports it. */
  function failNextQuery(error: Error & { code?: string }) {
    vi.spyOn(db, "query").mockRejectedValueOnce(error);
  }

  it("answers 409 for a duplicate ISBN", async () => {
    const admin = await seedUser("ADMIN");
    await as(admin).post("/api/v1/books").send(book);

    const res = await as(admin).post("/api/v1/books").send(book);

    expect(res.status).toBe(409);
    expectSafeBody(res.body);
  });

  it("answers 400 for a path id that is not a UUID", async () => {
    const admin = await seedUser("ADMIN");

    const updated = await as(admin).put("/api/v1/books/not-a-uuid").send(book);
    const fines = await as(admin).get("/api/v1/users/not-a-uuid/fines");

    expect(updated.status).toBe(400);
    expectSafeBody(updated.body);
    expect(fines.status).toBe(400);
    expectSafeBody(fines.body);
  });

  it("refuses to delete a book that has loan history", async () => {
    const [admin, user] = [await seedUser("ADMIN"), await seedUser()];
    const bookId = await seedBook(1);
    await as(user).post("/api/v1/loans").send({ bookId });
    await as(user).post("/api/v1/returns").send({ bookId });

    const res = await as(admin).delete(`/api/v1/books/${bookId}`);

    expect(res.status).toBe(409);
    expect(res.body.message).toBe("Book has loan or reservation history and cannot be deleted");
    expectSafeBody(res.body);
  });

  it("still answers 204 when the book to delete does not exist", async () => {
    const admin = await seedUser("ADMIN");

    const res = await as(admin).delete("/api/v1/books/00000000-0000-4000-8000-000000000000");

    expect(res.status).toBe(204);
  });

  it("deletes a book without history", async () => {
    const admin = await seedUser("ADMIN");

    const res = await as(admin).delete(`/api/v1/books/${await seedBook(1)}`);

    expect(res.status).toBe(204);
  });

  it("rejects a title longer than the column and a total above INT range", async () => {
    const admin = await seedUser("ADMIN");

    const longTitle = await as(admin).post("/api/v1/books").send({ ...book, title: "x".repeat(256) });
    const hugeTotal = await as(admin).post("/api/v1/books").send({ ...book, totalCopies: 2147483648 });
    const longName = await as(admin).post("/api/v1/users").send({ name: "n".repeat(121), email: "long@example.com", password: PASSWORD });

    for (const res of [longTitle, hugeTotal, longName]) {
      expect(res.status).toBe(400);
      expect(res.body.code).toBe("VALIDATION_ERROR");
    }
  });

  it("answers 400 for malformed JSON without logging the body", async () => {
    const logged = [vi.spyOn(logger, "error"), vi.spyOn(logger, "warn"), vi.spyOn(logger, "info")];

    const res = await request(app)
      .post("/api/v1/auth/login")
      .set("X-Bypass-Rate-Limit", "true")
      .set("Content-Type", "application/json")
      .send('{"email": "a@example.com", "password": "hunter2-secret"');

    expect(res.status).toBe(400);
    expectSafeBody(res.body);
    expect(JSON.stringify(logged.flatMap((spy) => spy.mock.calls))).not.toContain("hunter2-secret");
  });

  it("answers 413 for a body over the limit when the size is not declared up front", async () => {
    // Chunked upload: no Content-Length, so only the JSON parser's own limit can catch it. Supertest resets the socket
    // while the server rejects the rest of the body, hence the plain http client.
    const server = app.listen(0);
    const { port } = server.address() as AddressInfo;

    const res = await new Promise<{ status?: number; body: string }>((resolve, reject) => {
      const req = http.request(
        { port, method: "POST", path: "/api/v1/auth/login", headers: { "Content-Type": "application/json", "Transfer-Encoding": "chunked" } },
        (response) => {
          let body = "";
          response.on("data", (chunk) => (body += chunk));
          response.on("end", () => resolve({ status: response.statusCode, body }));
        }
      );
      req.on("error", reject);
      req.write(`{"password":"${"x".repeat(MAX_REQUEST_BODY_BYTES)}`);
      req.end('"}');
    }).finally(() => server.close());

    expect(res.status).toBe(413);
    expectSafeBody(JSON.parse(res.body), "PAYLOAD_TOO_LARGE");
  });

  it("answers 413 with the standard body when the declared size is over the limit", async () => {
    // Only the header matters here: the request is refused before any body is read.
    const res = await request(app)
      .post("/api/v1/auth/login")
      .set("Content-Type", "application/json")
      .set("Content-Length", String(MAX_REQUEST_BODY_BYTES + 1));

    expect(res.status).toBe(413);
    expectSafeBody(res.body, "PAYLOAD_TOO_LARGE");
  });

  it("answers 403 for an origin that CORS does not allow", async () => {
    const res = await request(app).get("/api/v1/books").set("Origin", "https://evil.example");

    expect(res.status).toBe(403);
    expectSafeBody(res.body);
  });

  it.each([
    ["unique violation", "23505", 409],
    ["foreign key violation", "23503", 409],
    ["invalid text representation", "22P02", 400],
    ["string too long", "22001", 400],
    ["numeric out of range", "22003", 400]
  ])("maps a PostgreSQL %s (%s) to %i without leaking the driver message", async (_name, code, status) => {
    failNextQuery(Object.assign(new Error('duplicate key value violates unique constraint "books_isbn_key"'), { code }));

    const res = await request(app).get("/api/v1/books");

    expect(res.status).toBe(status);
    expectSafeBody(res.body);
  });

  it.each(["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "57P01", "57P03", "08006", "08001"])(
    "answers 503 and logs the failure when the database is unreachable (%s)",
    async (code) => {
      const logged = vi.spyOn(logger, "error");
      failNextQuery(Object.assign(new Error("connect ECONNREFUSED 10.0.0.5:5432"), { code }));

      const res = await request(app).get("/api/v1/books");

      expect(res.status).toBe(503);
      expectSafeBody(res.body, "SERVICE_UNAVAILABLE");
      expect(logged).toHaveBeenCalled();
    }
  );

  // The pg driver reports these without an error code.
  it.each([
    "timeout exceeded when trying to connect",
    "timeout expired",
    "Connection terminated due to connection timeout",
    "Connection terminated unexpectedly",
    "Client has encountered a connection error and is not queryable"
  ])("answers 503 when the driver only says: %s", async (message) => {
    failNextQuery(new Error(message));

    const res = await request(app).get("/api/v1/books");

    expect(res.status).toBe(503);
    expectSafeBody(res.body, "SERVICE_UNAVAILABLE");
  });

  it("keeps an unknown error a logged 500 that leaks nothing", async () => {
    const logged = vi.spyOn(logger, "error");
    failNextQuery(Object.assign(new Error('relation "books" does not exist'), { code: "42P01" }));

    const res = await request(app).get("/api/v1/books");

    expect(res.status).toBe(500);
    expectSafeBody(res.body, "INTERNAL_ERROR");
    expect(logged).toHaveBeenCalled();
  });
});
