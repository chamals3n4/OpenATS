ALTER TYPE "public"."rejection_email_status" ADD VALUE 'scheduled';--> statement-breakpoint
ALTER TYPE "public"."rejection_email_status" ADD VALUE 'sending';--> statement-breakpoint
ALTER TABLE "candidate_rejections" ADD COLUMN "scheduled_at" timestamp;--> statement-breakpoint
ALTER TABLE "candidate_rejections" ADD COLUMN "scheduled_subject" text;--> statement-breakpoint
ALTER TABLE "candidate_rejections" ADD COLUMN "scheduled_html" text;