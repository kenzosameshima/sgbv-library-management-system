import { PoolClientLike, withTransaction } from "../config/db";
import { Reservation } from "../models/types";
import { MS_PER_HOUR, RESERVATION_EXPIRATION_HOURS } from "../utils/constants";
import { HttpError } from "../utils/httpError";

/**
 * Brings a book's queue up to date: expires old holds, then offers every free copy to the next users in line.
 * Afterwards a copy is either free with nobody waiting, or held. Returns the number of free copies.
 * The caller must hold the lock on the book row.
 */
export async function advanceQueue(client: PoolClientLike, bookId: string): Promise<number> {
  await client.query(
    `UPDATE reservations
     SET status = 'EXPIRED'
     WHERE book_id = $1 AND status = 'AVAILABLE' AND expires_at <= NOW()`,
    [bookId]
  );

  const unheld = await unheldCopies(client, bookId);
  if (unheld === 0) {
    return 0;
  }

  const expiresAt = new Date(Date.now() + RESERVATION_EXPIRATION_HOURS * MS_PER_HOUR);
  const promoted = await client.query(
    `UPDATE reservations
     SET status = 'AVAILABLE', expires_at = $2
     WHERE id IN (
       SELECT id FROM reservations
       WHERE book_id = $1 AND status = 'QUEUED'
       ORDER BY created_at, id
       LIMIT $3
     )
     RETURNING id`,
    [bookId, expiresAt, unheld]
  );

  return unheld - promoted.rows.length;
}

async function unheldCopies(client: PoolClientLike, bookId: string): Promise<number> {
  // Lowering the total can leave more holds than copies, hence GREATEST.
  const { rows } = await client.query<{ unheld: number }>(
    `SELECT GREATEST(0, available_copies - (
       SELECT COUNT(*) FROM reservations WHERE book_id = $1 AND status = 'AVAILABLE'
     ))::int AS unheld
     FROM books WHERE id = $1`,
    [bookId]
  );
  return rows[0]?.unheld ?? 0;
}

/** Locks are taken in the same order as for loans (user, then book), so the two cannot deadlock. */
export async function createReservationForUser(userId: string, bookId: string): Promise<Reservation> {
  return withTransaction(async (client) => {
    const user = await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
    if (user.rows.length === 0) {
      throw new HttpError(404, "User not found");
    }

    const book = await client.query("SELECT id FROM books WHERE id = $1 FOR UPDATE", [bookId]);
    if (book.rows.length === 0) {
      throw new HttpError(404, "Book not found");
    }

    const activeLoan = await client.query(
      "SELECT 1 FROM loans WHERE user_id = $1 AND book_id = $2 AND status = 'ACTIVE'",
      [userId, bookId]
    );
    if (activeLoan.rows.length > 0) {
      throw new HttpError(409, "User already has this book on loan");
    }

    const freeCopies = await advanceQueue(client, bookId);

    const openReservation = await client.query(
      "SELECT 1 FROM reservations WHERE user_id = $1 AND book_id = $2 AND status IN ('QUEUED', 'AVAILABLE')",
      [userId, bookId]
    );
    if (openReservation.rows.length > 0) {
      throw new HttpError(409, "User already has an active reservation for this book");
    }

    if (freeCopies > 0) {
      throw new HttpError(400, "Book is available. No reservation needed");
    }

    const created = await client.query<Reservation>(
      `INSERT INTO reservations (user_id, book_id, status)
       VALUES ($1, $2, 'QUEUED')
       RETURNING *`,
      [userId, bookId]
    );
    return created.rows[0];
  });
}
