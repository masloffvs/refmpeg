CREATE TABLE "super_projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "projects" ADD COLUMN "super_project_id" uuid;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_super_project_id_super_projects_id_fk" FOREIGN KEY ("super_project_id") REFERENCES "public"."super_projects"("id") ON DELETE set null ON UPDATE no action;