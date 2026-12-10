ALTER TYPE "public"."staff_role" ADD VALUE 'support' BEFORE 'moderator';--> statement-breakpoint
ALTER TYPE "public"."staff_role" ADD VALUE 'owner';--> statement-breakpoint
CREATE TABLE "account_actions" (
	"id" bigint PRIMARY KEY NOT NULL,
	"user_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"rule" text,
	"message" text,
	"until" timestamp with time zone,
	"actor_id" bigint,
	"reason" text NOT NULL,
	"seen_at" timestamp with time zone,
	"appeal_text" text,
	"appealed_at" timestamp with time zone,
	"appeal_status" text,
	"appeal_answer" text,
	"appeal_decided_by" bigint,
	"appeal_decided_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "banned_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "account_actions" ADD CONSTRAINT "account_actions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_actions" ADD CONSTRAINT "account_actions_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_actions_user_idx" ON "account_actions" USING btree ("user_id","id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "account_actions_appeal_idx" ON "account_actions" USING btree ("appeal_status");