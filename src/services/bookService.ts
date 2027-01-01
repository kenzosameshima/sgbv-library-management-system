import { withTransaction } from "../config/db";
import { Book } from "../models/types";
import { BookDetails, updateBook } from "../repositories/bookRepository";
import { advanceQueue } from "./reservationService";

/** Updates a book and offers any copies it gained to the reservation queue. Null as in `updateBook`. */
export async function updateBookAndQueue(id: string, details: BookDetails): Promise<Book | null> {
  return withTransaction(async (client) => {
    const updated = await updateBook(id, details, async (text, params) => (await client.query<Book>(text, params)).rows);
    if (updated) {
      await advanceQueue(client, id);
    }
    return updated;
  });
}
