import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import { toast } from "react-toastify";
import { apiRequest } from "../api/client";
import { useAuth } from "../auth/useAuth";
import type { Book, Loan } from "../types";
import { formatMoney } from "../constants";

async function fetchActiveLoans(userId: string, token: string): Promise<{ loans: Loan[]; books: Book[] }> {
  const [history, books] = await Promise.all([
    apiRequest<Loan[]>(`/loans/history/${userId}`, { token }),
    apiRequest<Book[]>("/books")
  ]);

  return { loans: history.filter((loan) => loan.status === "ACTIVE"), books };
}

export default function LoansPage() {
  const { token, user } = useAuth();
  const [bookId, setBookId] = useState("");
  const [targetUserId, setTargetUserId] = useState("");
  const [activeLoans, setActiveLoans] = useState<Loan[]>([]);
  const [books, setBooks] = useState<Book[]>([]);

  const effectiveUserId = user?.role === "ADMIN" && targetUserId ? targetUserId : user?.id;

  const loadActiveLoans = useCallback(async () => {
    if (!token || !effectiveUserId) return;

    const { loans, books: allBooks } = await fetchActiveLoans(effectiveUserId, token);
    setActiveLoans(loans);
    setBooks(allBooks);
  }, [token, effectiveUserId]);

  useEffect(() => {
    void (async () => {
      try {
        await loadActiveLoans();
      } catch {
        setActiveLoans([]);
        setBooks([]);
      }
    })();
  }, [loadActiveLoans]);

  const booksMap = useMemo(() => {
    return new Map(books.map((book) => [book.id, book]));
  }, [books]);

  async function handleLoan(event: FormEvent) {
    event.preventDefault();
    if (!token) return;

    const payload: Record<string, string> = { bookId };
    if (user?.role === "ADMIN" && targetUserId) {
      payload.userId = targetUserId;
    }

    try {
      await apiRequest("/loans", {
        method: "POST",
        token,
        body: JSON.stringify(payload)
      });
      toast.success("Loan created successfully");
      loadActiveLoans().catch(() => undefined);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not create loan");
    }
  }

  async function handleReturnByLoanId(loanId: string) {
    if (!token) return;

    const payload: Record<string, string> = { loanId };
    if (user?.role === "ADMIN" && targetUserId) {
      payload.userId = targetUserId;
    }

    try {
      const response = await apiRequest<{ fineAmount: number }>("/returns", {
        method: "POST",
        token,
        body: JSON.stringify(payload)
      });

      if (response.fineAmount > 0) {
        toast.warn(`Return recorded with a fine of ${formatMoney(response.fineAmount)}`);
      } else {
        toast.success("Return recorded with no fine");
      }
      loadActiveLoans().catch(() => undefined);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not return loan");
    }
  }

  return (
    <section>
      <header className="page-header">
        <h2>Loans and Returns</h2>
        <p>Request a loan and return books without typing a book ID.</p>
      </header>

      <form className="panel-form" onSubmit={handleLoan}>
        <label>
          Book ID (only needed to create a loan)
          <input value={bookId} onChange={(event) => setBookId(event.target.value)} required />
        </label>

        {user?.role === "ADMIN" && (
          <label>
            User ID (opcional)
            <input value={targetUserId} onChange={(event) => setTargetUserId(event.target.value)} />
          </label>
        )}

        <div className="row-actions">
          <button type="submit">Request Loan</button>
        </div>
      </form>

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Loan ID</th>
              <th>Book</th>
              <th>Due date</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {activeLoans.map((loan) => {
              const book = booksMap.get(loan.book_id);
              return (
                <tr key={loan.id}>
                  <td>{loan.id}</td>
                  <td>{book ? `${book.title} (${book.author})` : loan.book_id}</td>
                  <td>{new Date(loan.due_date).toLocaleDateString()}</td>
                  <td>
                    <button type="button" onClick={() => handleReturnByLoanId(loan.id)}>
                      Return
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
