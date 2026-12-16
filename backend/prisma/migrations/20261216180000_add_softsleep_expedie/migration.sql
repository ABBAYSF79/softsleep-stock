-- SoftSleep EXPEDIE delivery: status, fulfillment mode, assignment, attempt history

-- OrderStatus: add EXPEDIE (PillowOrder shares the MySQL ENUM)
ALTER TABLE `Order` MODIFY `status` ENUM('PENDING', 'IN_PROCESS', 'DELIVERED', 'RETURNED', 'REPORTED', 'EXPEDIE') NOT NULL DEFAULT 'PENDING';
ALTER TABLE `PillowOrder` MODIFY `status` ENUM('PENDING', 'IN_PROCESS', 'DELIVERED', 'RETURNED', 'REPORTED', 'EXPEDIE') NOT NULL DEFAULT 'PENDING';

-- DeliveryService.fulfillmentMode
ALTER TABLE `DeliveryService` ADD COLUMN `fulfillmentMode` ENUM('AMANA', 'SOFTSLEEP', 'OTHER') NOT NULL DEFAULT 'OTHER';
CREATE INDEX `DeliveryService_fulfillmentMode_idx` ON `DeliveryService`(`fulfillmentMode`);

-- Order assignment fields
ALTER TABLE `Order` ADD COLUMN `assignedLivreurId` INTEGER NULL;
ALTER TABLE `Order` ADD COLUMN `expedieAt` DATETIME(3) NULL;
CREATE INDEX `Order_assignedLivreurId_status_idx` ON `Order`(`assignedLivreurId`, `status`);
CREATE INDEX `Order_expedieAt_idx` ON `Order`(`expedieAt`);
ALTER TABLE `Order` ADD CONSTRAINT `Order_assignedLivreurId_fkey` FOREIGN KEY (`assignedLivreurId`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- DeliveryAttempt history
CREATE TABLE `DeliveryAttempt` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `orderId` INTEGER NOT NULL,
    `livreurUserId` INTEGER NOT NULL,
    `attemptNumber` INTEGER NOT NULL,
    `startedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `endedAt` DATETIME(3) NULL,
    `result` ENUM('IN_PROGRESS', 'DELIVERED', 'RETURNED_TO_PENDING') NOT NULL DEFAULT 'IN_PROGRESS',
    `startedByUserId` INTEGER NULL,
    `endedByUserId` INTEGER NULL,
    `note` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    PRIMARY KEY (`id`),
    UNIQUE INDEX `DeliveryAttempt_orderId_attemptNumber_key`(`orderId`, `attemptNumber`),
    INDEX `DeliveryAttempt_orderId_startedAt_idx`(`orderId`, `startedAt`),
    INDEX `DeliveryAttempt_livreurUserId_idx`(`livreurUserId`),
    INDEX `DeliveryAttempt_result_idx`(`result`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `DeliveryAttempt` ADD CONSTRAINT `DeliveryAttempt_orderId_fkey` FOREIGN KEY (`orderId`) REFERENCES `Order`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `DeliveryAttempt` ADD CONSTRAINT `DeliveryAttempt_livreurUserId_fkey` FOREIGN KEY (`livreurUserId`) REFERENCES `User`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `DeliveryAttempt` ADD CONSTRAINT `DeliveryAttempt_startedByUserId_fkey` FOREIGN KEY (`startedByUserId`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `DeliveryAttempt` ADD CONSTRAINT `DeliveryAttempt_endedByUserId_fkey` FOREIGN KEY (`endedByUserId`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
