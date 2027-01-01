import { NextFunction, Request, Response } from "express";
import { ZodError } from "zod";
import { HttpError } from "../utils/httpError";
import { logger } from "../config/logger";
import {
  PG_ADMIN_SHUTDOWN,
  PG_CANNOT_CONNECT_NOW,
  PG_CONNECTION_EXCEPTION_CLASS,
  PG_FOREIGN_KEY_VIOLATION,
  PG_INVALID_TEXT_REPRESENTATION,
  PG_NUMERIC_VALUE_OUT_OF_RANGE,
  PG_STRING_DATA_RIGHT_TRUNCATION,
  PG_UNIQUE_VIOLATION
} from "../utils/constants";

/**
 * Standardised error response body
 */
interface ErrorResponse {
  code: string;
  message: string;
  details?: Record<string, string[]>;
  timestamp: string;
}

/** Connection-level failures reported by Node (err.code) rather than by PostgreSQL. */
const NETWORK_ERROR_CODES: readonly string[] = ["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT"];

/** Connection failures the pg driver reports with a message only, without a code. */
const DRIVER_CONNECTION_MESSAGE =
  /^(timeout exceeded when trying to connect|timeout expired|Connection terminated|Client has encountered a connection error)/;

/** SQLSTATE codes that mean the client sent something the database cannot store. */
const BAD_INPUT_CODES: readonly string[] = [
  PG_INVALID_TEXT_REPRESENTATION,
  PG_STRING_DATA_RIGHT_TRUNCATION,
  PG_NUMERIC_VALUE_OUT_OF_RANGE
];

/** Reads the string `code` that Node and the pg driver attach to their errors. */
function errorCode(err: unknown): string | undefined {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : undefined;
}

function isConnectionFailure(err: Error, code: string | undefined): boolean {
  if (code === undefined) {
    return DRIVER_CONNECTION_MESSAGE.test(err.message);
  }

  return (
    NETWORK_ERROR_CODES.includes(code) ||
    code === PG_ADMIN_SHUTDOWN ||
    code === PG_CANNOT_CONNECT_NOW ||
    code.startsWith(PG_CONNECTION_EXCEPTION_CLASS)
  );
}

/** HTTP status of a body-parser error (`type` is its marker, e.g. "entity.parse.failed"), if it is one. */
function bodyParserStatus(err: unknown): number | undefined {
  const { type, status, statusCode } = err as { type?: unknown; status?: unknown; statusCode?: unknown };
  const value = typeof status === "number" ? status : statusCode;
  return typeof type === "string" && typeof value === "number" && value >= 400 && value < 500 ? value : undefined;
}

/** Our own wording for body-parser failures: their messages can echo parts of the request. */
function bodyParserResponse(err: Error, status: number, timestamp: string): ErrorResponse {
  const type = (err as { type?: string }).type;

  if (type === "entity.parse.failed") {
    return { code: "INVALID_JSON", message: "Request body is not valid JSON", timestamp };
  }

  if (status === 413) {
    return { code: "PAYLOAD_TOO_LARGE", message: "Request body is too large", timestamp };
  }

  return { code: "BAD_REQUEST", message: "Request body could not be processed", timestamp };
}

/** Logged server-side only; stack traces are kept out of production logs. */
function logUnhandled(err: Error, req: Request, message: string): void {
  logger.error(
    {
      path: req.path,
      method: req.method,
      err: process.env.NODE_ENV === "production" ? { name: err.name, type: err.constructor.name } : err
    },
    message
  );
}

/**
 * Central error handler with a standard response shape.
 * Never exposes stack traces or internal details to the client.
 */
export function secureErrorHandler(err: Error, req: Request, res: Response, _next: NextFunction): void {
  const timestamp = new Date().toISOString();

  // Zod validation errors
  if (err instanceof ZodError) {
    const details: Record<string, string[]> = {};

    err.issues.forEach((issue) => {
      const path = issue.path.join(".");
      if (!details[path]) {
        details[path] = [];
      }
      details[path].push(issue.message);
    });

    const response: ErrorResponse = {
      code: "VALIDATION_ERROR",
      message: "Invalid input data",
      details,
      timestamp
    };

    res.status(400).json(response);
    return;
  }

  // Known HTTP errors
  if (err instanceof HttpError) {
    const response: ErrorResponse = {
      code: err.code || "HTTP_ERROR",
      message: err.message,
      timestamp
    };

    res.status(err.statusCode).json(response);
    return;
  }

  // Body-parser failures are client mistakes. Never log them: the error carries the raw body (passwords included).
  const parserStatus = bodyParserStatus(err);
  if (parserStatus !== undefined) {
    res.status(parserStatus).json(bodyParserResponse(err, parserStatus, timestamp));
    return;
  }

  const code = errorCode(err);

  // Constraint violations caused by what the client sent; the driver message names tables and constraints, so it is dropped
  if (code === PG_UNIQUE_VIOLATION) {
    res.status(409).json({ code: "CONFLICT", message: "Resource already exists", timestamp } satisfies ErrorResponse);
    return;
  }

  if (code === PG_FOREIGN_KEY_VIOLATION) {
    res.status(409).json({ code: "CONFLICT", message: "Request conflicts with related records", timestamp } satisfies ErrorResponse);
    return;
  }

  if (code !== undefined && BAD_INPUT_CODES.includes(code)) {
    res.status(400).json({ code: "INVALID_INPUT", message: "Invalid input data", timestamp } satisfies ErrorResponse);
    return;
  }

  // The database is the problem, not the request: tell the client to retry later and keep the cause in the logs
  if (isConnectionFailure(err, code)) {
    logUnhandled(err, req, "Database unavailable");
    res.status(503).json({ code: "SERVICE_UNAVAILABLE", message: "Service temporarily unavailable", timestamp } satisfies ErrorResponse);
    return;
  }

  // Anything else: do not leak internals
  logUnhandled(err, req, "Unhandled error");
  res.status(500).json({ code: "INTERNAL_ERROR", message: "Internal server error", timestamp } satisfies ErrorResponse);
}
