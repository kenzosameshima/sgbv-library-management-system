import { NextFunction, Request, Response } from "express";
import { reservationSchema } from "../schemas/reservation";
import { createReservationForUser } from "../services/reservationService";
import { HttpError } from "../utils/httpError";

export async function createReservationHandler(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const payload = reservationSchema.parse(req.body);
    const userId = req.user?.role === "ADMIN" && payload.userId ? payload.userId : req.user?.id;

    if (!userId) {
      throw new HttpError(401, "User not authenticated");
    }

    const reservation = await createReservationForUser(userId, payload.bookId);
    res.status(201).json(reservation);
  } catch (error) {
    next(error);
  }
}
