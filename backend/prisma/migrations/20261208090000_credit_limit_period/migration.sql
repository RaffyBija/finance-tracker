-- CreateEnum
CREATE TYPE "CreditLimitPeriod" AS ENUM ('MONTHLY', 'WEEKLY');

-- AlterTable
ALTER TABLE "accounts" ADD COLUMN "creditLimitPeriod" "CreditLimitPeriod" NOT NULL DEFAULT 'MONTHLY';
