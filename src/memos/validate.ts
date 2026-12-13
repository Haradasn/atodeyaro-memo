import { z } from "zod";

export const createMemoSchema = z.object({
  text: z.string().trim().min(1).max(4000),
  source: z.enum(["shortcut", "web"]).default("web"),
  idempotencyKey: z.string().min(1).max(100).optional(),
});

export const statusSchema = z.object({ status: z.enum(["open", "done", "dropped"]) });

export const placeSchema = z.object({ place: z.string().trim().min(1).max(200) });

export const isUuid = (s: string) => z.uuid().safeParse(s).success;
