-- CreateTable
CREATE TABLE "PhonePairing" (
    "phoneNumber" TEXT NOT NULL PRIMARY KEY,
    "chatId" BIGINT NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateIndex
CREATE INDEX "PhonePairing_chatId_idx" ON "PhonePairing"("chatId");

