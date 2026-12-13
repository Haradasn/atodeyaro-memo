CREATE TABLE "memo_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"memo_id" uuid NOT NULL,
	"text" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"idempotency_key" text,
	CONSTRAINT "memo_notes_idempotency_key_unique" UNIQUE("idempotency_key")
);
--> statement-breakpoint
ALTER TABLE "memos" ADD COLUMN "organize_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "memo_notes" ADD CONSTRAINT "memo_notes_memo_id_memos_id_fk" FOREIGN KEY ("memo_id") REFERENCES "public"."memos"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "memo_notes_memo_idx" ON "memo_notes" USING btree ("memo_id","created_at");