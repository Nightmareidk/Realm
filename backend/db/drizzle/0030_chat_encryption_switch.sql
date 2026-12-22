ALTER TYPE "public"."message_type" ADD VALUE 'system_encryption';--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "e2ee_on_by" bigint;--> statement-breakpoint
ALTER TABLE "channels" ADD COLUMN "e2ee_changed_at" timestamp with time zone;