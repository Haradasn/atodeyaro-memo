ALTER TABLE "memos" ADD COLUMN "dropped_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "memos_closed_idx" ON "memos" USING btree (coalesce("done_at", "dropped_at") desc,"id" desc) WHERE "memos"."status" <> 'open';--> statement-breakpoint
UPDATE "memos" SET "dropped_at" = coalesce((SELECT max("e"."created_at") FROM "events" "e" WHERE "e"."memo_id" = "memos"."id" AND "e"."kind" = 'dropped'), "memos"."created_at") WHERE "memos"."status" = 'dropped';
