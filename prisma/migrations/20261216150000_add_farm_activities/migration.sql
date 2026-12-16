CREATE TYPE "ActivityType" AS ENUM (
    'WATERING',
    'FERTILIZER',
    'PRUNING',
    'SPRAYING',
    'WEEDING',
    'OTHER'
);

CREATE TABLE "farm_activities" (
    "id" TEXT NOT NULL,
    "cycleId" TEXT NOT NULL,
    "type" "ActivityType" NOT NULL,
    "doneAt" TIMESTAMP(3) NOT NULL,
    "productName" TEXT,
    "quantity" DOUBLE PRECISION,
    "unit" TEXT,
    "target" TEXT,
    "preHarvestDays" INTEGER,
    "note" TEXT,
    "expenseId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "farm_activities_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "farm_activities_cycleId_doneAt_idx" ON "farm_activities"("cycleId", "doneAt");
CREATE INDEX "farm_activities_type_idx" ON "farm_activities"("type");
CREATE INDEX "farm_activities_expenseId_idx" ON "farm_activities"("expenseId");

ALTER TABLE "farm_activities"
ADD CONSTRAINT "farm_activities_cycleId_fkey"
FOREIGN KEY ("cycleId") REFERENCES "farm_cycles"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "farm_activities"
ADD CONSTRAINT "farm_activities_expenseId_fkey"
FOREIGN KEY ("expenseId") REFERENCES "expenses"("id")
ON DELETE SET NULL ON UPDATE CASCADE;
