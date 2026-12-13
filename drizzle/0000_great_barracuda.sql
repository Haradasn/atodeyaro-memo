CREATE TABLE "memos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"raw_text" text NOT NULL,
	"title" text,
	"category" text,
	"deadline" timestamp with time zone,
	"effort_minutes" integer,
	"status" text DEFAULT 'open' NOT NULL,
	"sort_key" double precision NOT NULL,
	"pinned_until" timestamp with time zone,
	"priority_reason" text,
	"applied_rule_ids" text[] DEFAULT '{}' NOT NULL,
	"place" text,
	"source" text NOT NULL,
	"idempotency_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"done_at" timestamp with time zone,
	CONSTRAINT "memos_idempotency_key_unique" UNIQUE("idempotency_key")
);
