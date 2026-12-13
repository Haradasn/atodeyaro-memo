import { z } from "zod";

export const createMemoSchema = z.object({
  text: z.string().trim().min(1).max(4000),
  source: z.enum(["shortcut", "web"]).default("web"),
  idempotencyKey: z.string().min(1).max(100).optional(),
});

export const patchMemoSchema = z
  .object({
    status: z.enum(["open", "done", "dropped"]),
    title: z.string().trim().min(1).max(200),
    category: z.string().trim().min(1).max(20).nullable(),
    deadline: z.iso.datetime({ offset: true }).nullable(),
    effortMinutes: z.number().int().min(1).max(10080).nullable(),
    pinned: z.literal(false),
  })
  .partial()
  .refine((v) => Object.values(v).some((x) => x !== undefined));

export const placeSchema = z.object({ place: z.string().trim().min(1).max(200) });

export const isUuid = (s: string) => z.uuid().safeParse(s).success;
