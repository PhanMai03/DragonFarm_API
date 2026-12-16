ALTER TABLE "expenses"
ADD COLUMN "isCredit" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "supplierName" TEXT,
ADD COLUMN "dueDate" TIMESTAMP(3);

CREATE INDEX "expenses_supplierName_idx" ON "expenses"("supplierName");

CREATE TABLE "expense_payments" (
    "id" TEXT NOT NULL,
    "expenseId" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "paidAt" TIMESTAMP(3) NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "expense_payments_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "expense_payments_expenseId_idx" ON "expense_payments"("expenseId");

ALTER TABLE "expense_payments"
ADD CONSTRAINT "expense_payments_expenseId_fkey"
FOREIGN KEY ("expenseId") REFERENCES "expenses"("id")
ON DELETE CASCADE ON UPDATE CASCADE;
