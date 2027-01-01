import { describe, expect, it } from "vitest";
import { assertJwtSecrets } from "../../src/config/env";

const STRONG_ACCESS = "a".repeat(32);
const STRONG_REFRESH = "b".repeat(32);

// Every secret ever published in .env.example or docker-compose.yml.
const PUBLISHED_PLACEHOLDERS = [
  "change-this-access-secret",
  "change-this-refresh-secret",
  "local-access-secret-change-me",
  "local-refresh-secret-change-me"
];

describe("assertJwtSecrets", () => {
  it("accepts two distinct strong secrets in production", () => {
    expect(() => assertJwtSecrets("production", STRONG_ACCESS, STRONG_REFRESH)).not.toThrow();
  });

  it("accepts the .env.example placeholders outside production", () => {
    expect(() =>
      assertJwtSecrets("development", "change-this-access-secret", "change-this-refresh-secret")
    ).not.toThrow();
  });

  it.each(["development", "test", "production"])("rejects identical secrets in %s", (nodeEnv) => {
    expect(() => assertJwtSecrets(nodeEnv, STRONG_ACCESS, STRONG_ACCESS)).toThrow(
      /JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must differ/
    );
  });

  it.each([
    ["JWT_ACCESS_SECRET", "short", STRONG_REFRESH],
    ["JWT_REFRESH_SECRET", STRONG_ACCESS, "short"]
  ])("rejects a short %s in production", (variable, access, refresh) => {
    expect(() => assertJwtSecrets("production", access, refresh)).toThrow(
      new RegExp(`${variable} must be at least 32 characters`)
    );
  });

  it("accepts a secret of exactly 32 characters in production", () => {
    expect(() => assertJwtSecrets("production", "x".repeat(32), "y".repeat(32))).not.toThrow();
  });

  it("allows short secrets outside production", () => {
    expect(() => assertJwtSecrets("development", "short-a", "short-b")).not.toThrow();
  });

  it.each(PUBLISHED_PLACEHOLDERS)("rejects the published placeholder %s in production", (placeholder) => {
    expect(() => assertJwtSecrets("production", placeholder, STRONG_REFRESH)).toThrow(
      /JWT_ACCESS_SECRET is a placeholder/
    );
    expect(() => assertJwtSecrets("production", STRONG_ACCESS, placeholder)).toThrow(
      /JWT_REFRESH_SECRET is a placeholder/
    );
  });

  it("never includes the secret values in the error", () => {
    const secret = "s3cr3t-value-that-must-not-leak";
    const cases: Array<[string, string, string]> = [
      ["production", secret, secret],
      ["production", secret, STRONG_REFRESH],
      ["production", "change-this-access-secret", STRONG_REFRESH],
      ["production", "short-leaky", STRONG_REFRESH]
    ];

    for (const [nodeEnv, access, refresh] of cases) {
      let message = "";
      try {
        assertJwtSecrets(nodeEnv, access, refresh);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).not.toBe("");
      expect(message).not.toContain(access);
      expect(message).not.toContain(refresh);
    }
  });

  it("tells the operator how to fix it", () => {
    expect(() => assertJwtSecrets("production", "short", STRONG_REFRESH)).toThrow(/randomBytes/);
  });
});
