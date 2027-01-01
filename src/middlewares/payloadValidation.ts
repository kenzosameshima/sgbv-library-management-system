import { Request, Response, NextFunction } from "express";
import { HttpError } from "../utils/httpError";

/** Rejects requests whose declared Content-Length exceeds `maxSize` bytes (denial-of-service guard). */
export function validatePayloadSize(maxSize: number) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const contentLength = parseInt(req.headers["content-length"] || "0", 10);

    if (contentLength > maxSize) {
      next(new HttpError(413, `Request body must not exceed ${maxSize / 1024}KB`, "PAYLOAD_TOO_LARGE"));
      return;
    }

    next();
  };
}
