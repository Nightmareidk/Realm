ALTER TYPE "public"."message_type" ADD VALUE 'system_disappear';--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "disappear_after" integer;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "messages_expires_idx" ON "messages" USING btree ("expires_at") WHERE "messages"."expires_at" is not null and "messages"."deleted_at" is null;