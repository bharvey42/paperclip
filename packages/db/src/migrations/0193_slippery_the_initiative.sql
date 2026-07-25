-- The cloud_upstream_connections / cloud_upstream_runs tables, their foreign
-- keys and their indexes are already created idempotently by
-- 0089_cloud_upstreams, which now runs ahead of this migration. Re-issuing the
-- plain CREATE TABLE / ADD CONSTRAINT / CREATE INDEX statements here aborted the
-- migration with "relation already exists", so only the heartbeat_runs index
-- rework -- the part of this migration 0089 does not cover -- remains.
DROP INDEX IF EXISTS "heartbeat_runs_company_agent_started_idx";--> statement-breakpoint
CREATE INDEX "heartbeat_runs_company_agent_started_idx" ON "heartbeat_runs" USING btree ("company_id","agent_id","started_at" DESC NULLS LAST);
