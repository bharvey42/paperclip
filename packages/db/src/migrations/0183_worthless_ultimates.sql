DROP INDEX "activity_log_company_created_idx";--> statement-breakpoint
CREATE INDEX "activity_log_company_created_idx" ON "activity_log" USING btree ("company_id","created_at" DESC NULLS LAST);