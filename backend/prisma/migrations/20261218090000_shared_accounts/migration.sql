-- AlterEnum
ALTER TYPE "AccountRole" ADD VALUE 'SHARED';

-- AlterTable
ALTER TABLE "budgets" ADD COLUMN "accountId" TEXT;

-- AddForeignKey
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
