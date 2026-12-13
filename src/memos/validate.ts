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
    closedAt: z.iso.datetime({ offset: true }),
    release: z.array(z.enum(["title", "category", "deadline", "effortMinutes"])).min(1).max(4),
  })
  .partial()
  .refine((v) => Object.entries(v).some(([k, x]) => k !== "closedAt" && x !== undefined));

export const noteSchema = z.object({
  text: z.string().trim().min(1).max(4000),
  idempotencyKey: z.string().min(1).max(100),
});

export const placeSchema = z.object({ place: z.string().trim().min(1).max(200) });

export const isUuid = (s: string) => z.uuid().safeParse(s).success;
