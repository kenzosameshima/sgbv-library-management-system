import { z } from "zod";
import { PG_INT_MAX } from "../utils/constants";
import { createStringSchema } from "../utils/validation";

export const bookSchema = z.object({
  title: createStringSchema(1, 255, "Title"),
  author: createStringSchema(1, 255, "Author"),
  category: createStringSchema(1, 100, "Category"),
  isbn: createStringSchema(10, 20, "ISBN"),
  totalCopies: z.number().int().positive("Total copies must be positive").max(PG_INT_MAX, "Total copies is too large")
}).strict();
