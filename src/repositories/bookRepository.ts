import { query } from "../config/db";
import { Book } from "../models/types";

export interface BookDetails {
  title: string;
  author: string;
  category: string;
  isbn: string;
  totalCopies: number;
}

export async function createBook(data: BookDetails): Promise<Book> {
  const rows = await query<Book>(
    `INSERT INTO books (title, author, category, isbn, total_copies, available_copies)
     VALUES ($1, $2, $3, $4, $5, $5)
     RETURNING *`,
    [data.title, data.author, data.category, data.isbn, data.totalCopies]
  );

  return rows[0];
}

/**
 * `run` lets the update join a transaction.
 * Returns null when the book does not exist or when the new total is lower than the copies currently on loan.
 */
export async function updateBook(
  id: string,
  data: BookDetails,
  run: (text: string, params: unknown[]) => Promise<Book[]> = query
): Promise<Book | null> {
  const rows = await run(
    `UPDATE books
     SET title = $2,
         author = $3,
         category = $4,
         isbn = $5,
         total_copies = $6,
         available_copies = available_copies + ($6 - total_copies)
     WHERE id = $1 AND $6 >= total_copies - available_copies
     RETURNING *`,
    [id, data.title, data.author, data.category, data.isbn, data.totalCopies]
  );

  return rows[0] ?? null;
}

export async function deleteBook(id: string): Promise<void> {
  await query("DELETE FROM books WHERE id = $1", [id]);
}

export async function findBookById(id: string): Promise<Book | null> {
  const rows = await query<Book>("SELECT * FROM books WHERE id = $1", [id]);
  return rows[0] ?? null;
}

export async function listBooks(filters: { title?: string; author?: string; category?: string }): Promise<Book[]> {
  const conditions: string[] = [];
  const params: string[] = [];

  if (filters.title) {
    params.push(`%${filters.title}%`);
    conditions.push(`title ILIKE $${params.length}`);
  }

  if (filters.author) {
    params.push(`%${filters.author}%`);
    conditions.push(`author ILIKE $${params.length}`);
  }

  if (filters.category) {
    params.push(`%${filters.category}%`);
    conditions.push(`category ILIKE $${params.length}`);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  return query<Book>(`SELECT * FROM books ${where} ORDER BY title`, params);
}
