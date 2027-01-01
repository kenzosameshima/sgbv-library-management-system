import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

// A real emitter makes an "error" event with no listener throw, exactly like the real pool does.
const mocks = vi.hoisted(async () => {
  const { EventEmitter: Emitter } = await import("node:events");
  const pool = Object.assign(new Emitter(), { connect: vi.fn(), query: vi.fn(), end: vi.fn() });
  return { pool, options: undefined as Record<string, unknown> | undefined };
});

vi.mock("pg", async () => {
  const shared = await mocks;
  return {
    Pool: class {
      constructor(options: Record<string, unknown>) {
        shared.options = options;
        return shared.pool;
      }
    }
  };
});

import { logger } from "../../src/config/logger";
import { withTransaction } from "../../src/config/db";
import { DB_CONNECTION_TIMEOUT_MS } from "../../src/utils/constants";

const shared = await mocks;
const { pool } = shared;

class FakeClient extends EventEmitter {
  query = vi.fn<(text: string) => Promise<unknown>>(async () => ({ rows: [] }));
  release = vi.fn();
}

let client: FakeClient;
const errorLog = vi.spyOn(logger, "error");

beforeEach(() => {
  client = new FakeClient();
  pool.connect.mockReset().mockResolvedValue(client);
  errorLog.mockClear();
});

describe("pool configuration", () => {
  it("gives up on a connection attempt after the configured timeout", () => {
    expect(DB_CONNECTION_TIMEOUT_MS).toBe(5000);
    expect(shared.options).toMatchObject({ connectionTimeoutMillis: DB_CONNECTION_TIMEOUT_MS });
  });
});

describe("idle client errors", () => {
  it("are logged instead of crashing the process", () => {
    const failure = new Error("Connection terminated unexpectedly");

    expect(() => pool.emit("error", failure)).not.toThrow();
    expect(errorLog).toHaveBeenCalledWith(expect.objectContaining({ err: failure }), expect.any(String));
  });
});

describe("withTransaction", () => {
  it("commits and releases the client cleanly", async () => {
    const result = await withTransaction(async () => "done");

    expect(result).toBe("done");
    expect(client.query.mock.calls.map(([text]) => text)).toEqual(["BEGIN", "COMMIT"]);
    expect(client.release).toHaveBeenCalledOnce();
    expect(client.release).toHaveBeenCalledWith(undefined);
    expect(client.listenerCount("error")).toBe(0);
  });

  it("rolls back, rethrows the callback error and releases the client cleanly", async () => {
    const failure = new Error("business rule");

    await expect(
      withTransaction(async () => {
        throw failure;
      })
    ).rejects.toBe(failure);

    expect(client.query.mock.calls.map(([text]) => text)).toEqual(["BEGIN", "ROLLBACK"]);
    expect(client.release).toHaveBeenCalledWith(undefined);
    expect(client.listenerCount("error")).toBe(0);
  });

  it("keeps the original error and discards the client when ROLLBACK fails", async () => {
    const failure = new Error("business rule");
    const rollbackFailure = new Error("Connection terminated");
    client.query.mockImplementation(async (text) => {
      if (text === "ROLLBACK") {
        throw rollbackFailure;
      }
      return { rows: [] };
    });

    await expect(
      withTransaction(async () => {
        throw failure;
      })
    ).rejects.toBe(failure);

    expect(client.release).toHaveBeenCalledOnce();
    expect(client.release).toHaveBeenCalledWith(rollbackFailure);
    expect(errorLog).toHaveBeenCalledWith(expect.objectContaining({ err: rollbackFailure }), expect.any(String));
  });

  it("survives the connection dropping mid-transaction and discards the client", async () => {
    const drop = new Error("Connection terminated unexpectedly");

    const outcome = withTransaction(async () => {
      expect(() => client.emit("error", drop)).not.toThrow();
      return "done";
    });

    await expect(outcome).resolves.toBe("done");
    expect(client.release).toHaveBeenCalledWith(drop);
    expect(client.listenerCount("error")).toBe(0);
  });

  it("stops listening to the client once it is released", async () => {
    await withTransaction(async () => {
      expect(client.listenerCount("error")).toBe(1);
    });

    expect(client.listenerCount("error")).toBe(0);
  });
});
