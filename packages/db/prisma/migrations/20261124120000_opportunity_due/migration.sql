-- M4.1, the pipeline: each opportunity's next-action due date as a column, so the pipeline lists and flags overdue
-- ones without reading every record; filled from the records already stored.
-- AlterTable
ALTER TABLE "dr_opportunity" ADD COLUMN "due" DATE;

UPDATE "dr_opportunity" SET "due" = NULLIF("record"->>'due', '')::date WHERE "record"->>'due' ~ '^\d{4}-\d{2}-\d{2}$';

-- CreateIndex
CREATE INDEX "dr_opportunity_event_id_owner_id_idx" ON "dr_opportunity"("event_id", "owner_id");
