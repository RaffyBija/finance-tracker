-- CreateEnum
CREATE TYPE "AccountRole" AS ENUM ('INCOME_BILLS', 'SPENDING', 'SAVINGS');

-- AlterTable
ALTER TABLE "accounts" ADD COLUMN "role" "AccountRole" NOT NULL DEFAULT 'INCOME_BILLS';
