import { sql } from "drizzle-orm";
import { doublePrecision, index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

export type MemoStatus = "open" | "done" | "dropped";
export type OrganizeStatus = "pending" | "done" | "failed" | "skipped";
export type EditableField = "title" | "category" | "deadline" | "effortMinutes";
export type EventKind = "completed" | "dropped" | "reopened" | "rank_adjusted" | "edited";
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
  droppedAt: timestamp("dropped_at", { withTimezone: true }),
  organizeStatus: text("organize_status").$type<OrganizeStatus>().notNull().default("pending"),
  organizeAttempts: integer("organize_attempts").notNull().default(0),
  organizedAt: timestamp("organized_at", { withTimezone: true }),
  /** Lease: set while an organize run owns this memo; a run older than the lease is presumed crashed. */
  organizeStartedAt: timestamp("organize_started_at", { withTimezone: true }),
  ambiguousTerms: text("ambiguous_terms").array().notNull().default([]),
  clarifyQuestion: text("clarify_question"),
  /** Set (to the moment of a note or "organize again") when the memo needs organizing again; reorganizing = this is newer than organizedAt. */
  organizeRequestedAt: timestamp("organize_requested_at", { withTimezone: true }),
  userEdited: text("user_edited").$type<EditableField[]>().array().notNull().default([]),
}, (t) => [
  index("memos_closed_idx")
    .on(sql`coalesce(${t.doneAt}, ${t.droppedAt}) desc`, sql`${t.id} desc`)
    .where(sql`${t.status} <> 'open'`),
]);

export const events = pgTable("events", {
  id: uuid("id").primaryKey().defaultRandom(),
  kind: text("kind").$type<EventKind>().notNull(),
  memoId: uuid("memo_id")
    .notNull()
    .references(() => memos.id),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** A follow-up the user added to a memo ("付け足し"). Read-only; rawText is never changed. */
export const memoNotes = pgTable("memo_notes", {
  id: uuid("id").primaryKey().defaultRandom(),
  memoId: uuid("memo_id")
    .notNull()
    .references(() => memos.id),
  text: text("text").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  idempotencyKey: text("idempotency_key").unique(),
}, (t) => [index("memo_notes_memo_idx").on(t.memoId, t.createdAt)]);

export type MemoNote = typeof memoNotes.$inferSelect;

export type Memo = typeof memos.$inferSelect;
export type NewMemo = typeof memos.$inferInsert;
export type MemoEvent = typeof events.$inferSelect;

/** WebAuthn credentials (single user). Binary values are base64url text; transports are comma-joined. */
export const passkeys = pgTable("passkeys", {
  id: text("id").primaryKey(),
  publicKey: text("public_key").notNull(),
  counter: integer("counter").notNull().default(0),
  transports: text("transports").notNull().default(""),
  name: text("name").notNull().default(""),
  /** passkeyEpochTag() at registration: a different SESSION_SECRET makes the row unusable. */
  secretTag: text("secret_tag").notNull().default(""),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
});

export type Passkey = typeof passkeys.$inferSelect;
