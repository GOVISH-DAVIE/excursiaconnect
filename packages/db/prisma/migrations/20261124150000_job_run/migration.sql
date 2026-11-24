-- M4.2, scheduled jobs: one row per run of a job for its period, written with what the run did. The unique key
-- makes a second run for the same period impossible; the rows are the job log the lead reads.
-- CreateTable
CREATE TABLE "job_run" (
    "id" SERIAL NOT NULL,
    "job" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "ran_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "count" INTEGER NOT NULL DEFAULT 0,
    "summary" TEXT NOT NULL,

    CONSTRAINT "job_run_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "job_run_job_scope_period_key" ON "job_run"("job", "scope", "period");

-- CreateIndex
CREATE INDEX "job_run_scope_ran_at_idx" ON "job_run"("scope", "ran_at" DESC);
