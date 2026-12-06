-- CreateEnum
CREATE TYPE "BoardLinkPermission" AS ENUM ('NONE', 'EDIT');

-- CreateEnum
CREATE TYPE "BoardMemberPermission" AS ENUM ('EDIT');

-- CreateEnum
CREATE TYPE "BoardStrokeTool" AS ENUM ('PEN', 'ERASER');

-- CreateEnum
CREATE TYPE "BoardEraseScope" AS ENUM ('OWN', 'ALL');

-- CreateEnum
CREATE TYPE "BoardOpType" AS ENUM ('HIDE', 'SHOW', 'CLEAR', 'MERGE');

-- CreateTable
CREATE TABLE "Board" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "title" VARCHAR(100) NOT NULL DEFAULT '새 그리미티 보드',
    "linkPermission" "BoardLinkPermission" NOT NULL DEFAULT 'EDIT',
    "lastSeq" INTEGER NOT NULL DEFAULT 0,
    "maxMembers" INTEGER,
    "thumbnail" TEXT,
    "thumbnailSeq" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Board_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BoardMember" (
    "id" UUID NOT NULL,
    "boardId" UUID NOT NULL,
    "userId" UUID,
    "name" VARCHAR(30),
    "permission" "BoardMemberPermission",
    "visitedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BoardMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BoardStroke" (
    "boardId" UUID NOT NULL,
    "id" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "authorId" UUID NOT NULL,
    "v" INTEGER NOT NULL,
    "tool" "BoardStrokeTool" NOT NULL,
    "eraseScope" "BoardEraseScope" NOT NULL DEFAULT 'OWN',
    "brushId" VARCHAR(32) NOT NULL,
    "brushVersion" INTEGER NOT NULL,
    "color" VARCHAR(7) NOT NULL,
    "size" DOUBLE PRECISION NOT NULL,
    "channels" TEXT[],
    "points" JSON NOT NULL,
    "hiddenBySeq" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BoardStroke_pkey" PRIMARY KEY ("boardId","id")
);

-- CreateTable
CREATE TABLE "BoardOp" (
    "boardId" UUID NOT NULL,
    "seq" INTEGER NOT NULL,
    "id" UUID NOT NULL,
    "type" "BoardOpType" NOT NULL,
    "authorId" UUID NOT NULL,
    "strokeId" UUID,
    "data" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BoardOp_pkey" PRIMARY KEY ("boardId","seq")
);

-- CreateIndex
CREATE INDEX "Board_ownerId_createdAt_idx" ON "Board"("ownerId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "BoardMember_userId_visitedAt_idx" ON "BoardMember"("userId", "visitedAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "BoardMember_boardId_userId_key" ON "BoardMember"("boardId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "BoardMember_boardId_name_key" ON "BoardMember"("boardId", "name");

-- CreateIndex
CREATE INDEX "BoardStroke_boardId_authorId_idx" ON "BoardStroke"("boardId", "authorId");

-- CreateIndex
CREATE UNIQUE INDEX "BoardStroke_boardId_seq_key" ON "BoardStroke"("boardId", "seq");

-- CreateIndex
CREATE INDEX "BoardOp_boardId_authorId_type_seq_idx" ON "BoardOp"("boardId", "authorId", "type", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "BoardOp_boardId_id_key" ON "BoardOp"("boardId", "id");

-- AddForeignKey
ALTER TABLE "Board" ADD CONSTRAINT "Board_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BoardMember" ADD CONSTRAINT "BoardMember_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "Board"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BoardMember" ADD CONSTRAINT "BoardMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BoardStroke" ADD CONSTRAINT "BoardStroke_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "Board"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BoardStroke" ADD CONSTRAINT "BoardStroke_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "BoardMember"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BoardOp" ADD CONSTRAINT "BoardOp_boardId_fkey" FOREIGN KEY ("boardId") REFERENCES "Board"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BoardOp" ADD CONSTRAINT "BoardOp_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "BoardMember"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

