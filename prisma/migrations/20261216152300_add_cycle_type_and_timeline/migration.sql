CREATE TYPE "CycleType" AS ENUM ('NGHICH_VU', 'THUAN_VU');

ALTER TABLE "farm_cycles"
ADD COLUMN "cycleType" "CycleType" NOT NULL DEFAULT 'NGHICH_VU',
ADD COLUMN "lightingStartDate" TIMESTAMP(3),
ADD COLUMN "budDate" TIMESTAMP(3),
ADD COLUMN "bloomDate" TIMESTAMP(3),
ADD COLUMN "expectedHarvestDate" TIMESTAMP(3),
ADD COLUMN "actualHarvestDate" TIMESTAMP(3);

ALTER TABLE "farm_cycles"
ALTER COLUMN "bulbCount" DROP NOT NULL,
ALTER COLUMN "bulbWattage" DROP NOT NULL,
ALTER COLUMN "hoursPerNight" DROP NOT NULL;

UPDATE "farm_cycles" AS cycle
SET "actualHarvestDate" = (
    SELECT MAX(harvest."harvestedAt")
    FROM "harvests" AS harvest
    WHERE harvest."cycleId" = cycle."id"
)
WHERE EXISTS (
    SELECT 1
    FROM "harvests" AS harvest
    WHERE harvest."cycleId" = cycle."id"
);
