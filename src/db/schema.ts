import { sql } from "drizzle-orm";
import { date, doublePrecision, index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

export type MemoStatus = "open" | "done" | "dropped";
export type OrganizeStatus = "pending" | "done" | "failed" | "skipped";
export type EditableField = "title" | "category" | "deadline" | "effortMinutes";
export type EventKind = "completed" | "dropped" | "reopened" | "rank_adjusted" | "edited" | "reminder_feedback";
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

/** App settings (single row, id = 1). Times are HH:MM in Asia/Tokyo. Edited from the settings screen (Plan 4). */
export const settings = pgTable("settings", {
  id: integer("id").primaryKey().default(1),
  morningTime: text("morning_time").notNull().default("07:30"),
  nightTime: text("night_time").notNull().default("23:00"),
  dailyCap: integer("daily_cap").notNull().default(3),
  /** Multiplies the reminder lead time; nudged by the 「早すぎ／遅すぎ」 answers (0.5–2). */
  reminderFactor: doublePrecision("reminder_factor").notNull().default(1),
});

export type Settings = typeof settings.$inferSelect;

export const pushSubscriptions = pgTable("push_subscriptions", {
  id: uuid("id").primaryKey().defaultRandom(),
  endpoint: text("endpoint").notNull().unique(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastSuccessAt: timestamp("last_success_at", { withTimezone: true }),
  failures: integer("failures").notNull().default(0),
});

export type PushSubscriptionRow = typeof pushSubscriptions.$inferSelect;

export type NotificationKind = "morning" | "night" | "reminder" | "test";
/** sending = claimed by a tick; sent = delivered to at least one device; merged = a reminder folded into the next morning. */
export type NotificationStatus = "sending" | "sent" | "merged";

export const notifications = pgTable("notifications", {
  id: uuid("id").primaryKey().defaultRandom(),
  kind: text("kind").$type<NotificationKind>().notNull(),
  memoId: uuid("memo_id").references(() => memos.id),
  /** morning:YYYY-MM-DD, night:YYYY-MM-DD (the evening it closes), reminder:<memoId>:<deadline ISO>, test:<uuid> */
  dedupeKey: text("dedupe_key").notNull().unique(),
  status: text("status").$type<NotificationStatus>().notNull().default("sending"),
  scheduledFor: timestamp("scheduled_for", { withTimezone: true }).notNull(),
  sentAt: timestamp("sent_at", { withTimezone: true }),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
});

export type NotificationRow = typeof notifications.$inferSelect;

export type ClarificationStatus = "pending" | "answered" | "given_up";

/** Questions of the night review about ambiguous memos (one row per memo). */
export const clarifications = pgTable("clarifications", {
  id: uuid("id").primaryKey().defaultRandom(),
  memoId: uuid("memo_id")
    .notNull()
    .unique()
    .references(() => memos.id),
  question: text("question").notNull(),
  answer: text("answer"),
  candidates: text("candidates").array().notNull().default([]),
  status: text("status").$type<ClarificationStatus>().notNull().default("pending"),
  firstAskedOn: date("first_asked_on").notNull(),
  lastAskedOn: date("last_asked_on").notNull(),
  askedDays: integer("asked_days").notNull().default(1),
  answeredAt: timestamp("answered_at", { withTimezone: true }),
});

export type Clarification = typeof clarifications.$inferSelect;
