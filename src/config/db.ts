import { Pool, QueryResultRow } from "pg";
import { env } from "./env";
import { logger } from "./logger";
import { DB_CONNECTION_TIMEOUT_MS } from "../utils/constants";

const pool = new Pool({
  connectionString: env.databaseUrl,
  ssl: env.databaseSsl ? { rejectUnauthorized: true } : undefined,
  connectionTimeoutMillis: DB_CONNECTION_TIMEOUT_MS
});

// An idle client whose connection drops emits "error" on the pool; without a listener Node would crash the process.
pool.on("error", (error) => {
  logger.error({ err: error }, "Idle database client error");
});

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = []
): Promise<T[]> {
  const { rows } = await pool.query<T>(text, params);
  return rows;
}

export async function closePool(): Promise<void> {
  await pool.end();
}

export async function withTransaction<T>(callback: (client: PoolClientLike) => Promise<T>): Promise<T> {
  const client = await pool.connect();

  // The pool stops listening to a client while it is checked out, so a dropped connection would crash the process.
  let connectionError: Error | undefined;
  const onClientError = (error: Error): void => {
    connectionError = error;
    logger.error({ err: error }, "Database client error during transaction");
  };
  client.on("error", onClientError);

  // Passing an error to release() makes the pool discard the client instead of reusing a broken connection.
  let discardReason: Error | undefined;

  try {
    await client.query("BEGIN");
    const result = await callback(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch (rollbackError) {
      // Never let a failed rollback hide the error that caused it.
      logger.error({ err: rollbackError }, "Transaction rollback failed");
      discardReason = rollbackError instanceof Error ? rollbackError : new Error("Transaction rollback failed");
    }
    throw error;
  } finally {
    client.removeListener("error", onClientError);
    client.release(discardReason ?? connectionError);
  }
}

export interface PoolClientLike {
  query: <T extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]) => Promise<{ rows: T[] }>;
  release: () => void;
}
