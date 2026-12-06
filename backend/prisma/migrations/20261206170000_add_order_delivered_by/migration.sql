-- AlterTable
ALTER TABLE `Order` ADD COLUMN `deliveredByUserId` INTEGER NULL;

-- CreateIndex
CREATE INDEX `Order_deliveredByUserId_deliveredAt_idx` ON `Order`(`deliveredByUserId`, `deliveredAt`);

-- AddForeignKey
ALTER TABLE `Order` ADD CONSTRAINT `Order_deliveredByUserId_fkey` FOREIGN KEY (`deliveredByUserId`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
