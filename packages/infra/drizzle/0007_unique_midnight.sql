CREATE TABLE "dc0_files" (
	"key" text PRIMARY KEY NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dc0_outbox" (
	"key" text PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"project_id" uuid NOT NULL,
	"render" jsonb,
	"sent_hash" text,
	"state" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error_message" text,
	"next_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "dc0_settings" (
	"id" text PRIMARY KEY NOT NULL,
	"url" text NOT NULL,
	"project_key_sealed" text NOT NULL,
	"project_key_hint" text NOT NULL,
	"materializer_key_sealed" text,
	"materializer_key_hint" text,
	"renders" boolean NOT NULL,
	"backups" boolean NOT NULL,
	"error_message" text,
	"last_sent_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "dc0_outbox_due_idx" ON "dc0_outbox" USING btree ("state","next_at");