CREATE TABLE "events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"memo_id" uuid NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "memos" ADD COLUMN "organize_status" text DEFAULT 'pending' NOT NULL;--> statement-breakpoint
ALTER TABLE "memos" ADD COLUMN "organize_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "memos" ADD COLUMN "organized_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "memos" ADD COLUMN "ambiguous_terms" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "memos" ADD COLUMN "clarify_question" text;--> statement-breakpoint
ALTER TABLE "memos" ADD COLUMN "user_edited" text[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_memo_id_memos_id_fk" FOREIGN KEY ("memo_id") REFERENCES "public"."memos"("id") ON DELETE no action ON UPDATE no action;