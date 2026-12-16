CREATE TYPE "CycleStage" AS ENUM ('RECOVERY', 'LIGHTING', 'FRUIT_GROWING');

ALTER TABLE "farm_activities"
ADD COLUMN "stage" "CycleStage";
