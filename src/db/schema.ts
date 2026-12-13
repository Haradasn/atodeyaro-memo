import { doublePrecision, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

export type MemoStatus = "open" | "done" | "dropped";
export type MemoSource = "shortcut" | "web" | "line";

export const memos = pgTable("memos", {
  id: uuid("id").primaryKey().defaultRandom(),
  rawText: text("raw_text").notNull(),
  title: text("title"),
  category: text("category"),
  deadline: timestamp("deadline", { withTimezone: true }),
  effortMinutes: integer("effort_minutes"),
  status: text("status").$type<MemoStatus>().notNull().default("open"),
  sortKey: doublePrecision("sort_key").notNull(),
  pinnedUntil: timestamp("pinned_until", { withTimezone: true }),
  priorityReason: text("priority_reason"),
  appliedRuleIds: text("applied_rule_ids").array().notNull().default([]),
  place: text("place"),
  source: text("source").$type<MemoSource>().notNull(),
  idempotencyKey: text("idempotency_key").unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  doneAt: timestamp("done_at", { withTimezone: true }),
});

export type Memo = typeof memos.$inferSelect;
export type NewMemo = typeof memos.$inferInsert;
