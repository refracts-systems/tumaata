-- owner: identity
-- reviewed: 2026-12-24
-- generated-by: drizzle-kit 1.0.0-rc.4
-- rationale: a person may choose the name screens show for them; null keeps showing the e-mail.

ALTER TABLE "identity"."user_accounts" ADD COLUMN "display_name" text;--> statement-breakpoint
ALTER TABLE "identity"."user_accounts" ADD CONSTRAINT "user_accounts_display_name_check" CHECK ("display_name" is null or
        ("display_name" = btrim("display_name") and char_length("display_name") between 1 and 100));
