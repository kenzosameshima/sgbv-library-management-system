import { HttpError } from "../utils/httpError";
import { FINE_PER_DAY, LOAN_DAYS, MAX_ACTIVE_LOANS, MS_PER_DAY } from "../utils/constants";
import { PoolClientLike, withTransaction } from "../config/db";
import { Loan } from "../models/types";
import { advanceQueue } from "./reservationService";

const BOOK_UNAVAILABLE = "Book unavailable. Consider creating a reservation";

export interface ReturnResult {
  loan: Loan;
  fineAmount: number;
}

/**
 * All checks run inside the transaction, after locking the user and book rows,
 * so concurrent requests for the same user or book are serialised.
 */
export async function createLoanForUser(userId: string, bookId: string): Promise<Loan> {
  const dueDate = new Date(Date.now() + LOAN_DAYS * MS_PER_DAY);

  return withTransaction(async (client) => {
    const user = await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [userId]);
    if (user.rows.length === 0) {
      throw new HttpError(404, "User not found");
    }

    const pendingFines = await client.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM fines WHERE user_id = $1 AND paid = FALSE",
      [userId]
    );
    if (Number(pendingFines.rows[0].count) > 0) {
      throw new HttpError(400, "User has unpaid fines");
    }

    const activeLoans = await client.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM loans WHERE user_id = $1 AND status = 'ACTIVE'",
      [userId]
    );
    if (Number(activeLoans.rows[0].count) >= MAX_ACTIVE_LOANS) {
      throw new HttpError(400, "Maximum number of active loans reached");
    }

    const book = await client.query<{ available_copies: number }>(
      "SELECT available_copies FROM books WHERE id = $1 FOR UPDATE",
      [bookId]
    );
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

    // Once the queue is up to date, a copy is only up for grabs when nobody is waiting for it.
    const freeCopies = await advanceQueue(client, bookId);
    const fulfilled = await client.query(
      `UPDATE reservations
       SET status = 'FULFILLED'
       WHERE user_id = $1 AND book_id = $2 AND status = 'AVAILABLE'
       RETURNING id`,
      [userId, bookId]
    );
    const hasHold = fulfilled.rows.length > 0;
    if (book.rows[0].available_copies <= 0 || (freeCopies <= 0 && !hasHold)) {
      throw new HttpError(400, BOOK_UNAVAILABLE);
    }

    await client.query("UPDATE books SET available_copies = available_copies - 1 WHERE id = $1", [bookId]);

    const createdLoan = await client.query<Loan>(
      `INSERT INTO loans (user_id, book_id, due_date, status)
       VALUES ($1, $2, $3, 'ACTIVE')
       RETURNING *`,
      [userId, bookId, dueDate]
    );

    return createdLoan.rows[0];
  });
}

export async function returnLoanForUser(userId: string, bookId: string): Promise<ReturnResult> {
  return withTransaction(async (client) => {
    const found = await client.query<Loan>(
      `SELECT * FROM loans
       WHERE user_id = $1 AND book_id = $2 AND status = 'ACTIVE'
       ORDER BY created_at DESC
       LIMIT 1
       FOR UPDATE`,
      [userId, bookId]
    );

    if (found.rows.length === 0) {
      throw new HttpError(404, "Active loan not found for this user and book");
    }

    return finalizeLoan(client, found.rows[0]);
  });
}

export async function returnLoanByIdForUser(userId: string, loanId: string): Promise<ReturnResult> {
  return withTransaction(async (client) => {
    const found = await client.query<Loan>(
      "SELECT * FROM loans WHERE id = $1 AND status = 'ACTIVE' FOR UPDATE",
      [loanId]
    );

    if (found.rows.length === 0) {
      throw new HttpError(404, "Active loan not found");
    }

    if (found.rows[0].user_id !== userId) {
      throw new HttpError(403, "You do not have permission to return this loan");
    }

    return finalizeLoan(client, found.rows[0]);
  });
}

/** Shared return path: close the loan, free the copy, charge any fine, advance the queue. */
async function finalizeLoan(client: PoolClientLike, loan: Loan): Promise<ReturnResult> {
  // Same lock order as borrowing (user, then book); the fine would otherwise lock the user last and could deadlock.
  await client.query("SELECT id FROM users WHERE id = $1 FOR UPDATE", [loan.user_id]);

  const finalizedLoan = await client.query<Loan>(
    `UPDATE loans
     SET status = 'RETURNED', return_date = NOW()
     WHERE id = $1 AND status = 'ACTIVE'
     RETURNING *`,
    [loan.id]
  );

  if (finalizedLoan.rows.length === 0) {
    throw new HttpError(409, "Loan was already returned");
  }

  const finalized = finalizedLoan.rows[0];

  await client.query(
    `UPDATE books
     SET available_copies = LEAST(total_copies, available_copies + 1)
     WHERE id = $1`,
    [finalized.book_id]
  );

  const fineAmount = await applyFineIfOverdue(client, finalized);
  await advanceQueue(client, finalized.book_id);

  return { loan: finalized, fineAmount };
}

async function applyFineIfOverdue(client: PoolClientLike, loan: Loan): Promise<number> {
  const overdueMs = Date.now() - new Date(loan.due_date).getTime();
  if (overdueMs <= 0) {
    return 0;
  }

  const fineAmount = Math.ceil(overdueMs / MS_PER_DAY) * FINE_PER_DAY;

  await client.query(
    `INSERT INTO fines (user_id, loan_id, amount, paid)
     VALUES ($1, $2, $3, FALSE)`,
    [loan.user_id, loan.id, fineAmount]
  );

  return fineAmount;
}
