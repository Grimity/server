import { Injectable } from '@nestjs/common';
import { BoardLinkPermission, Prisma } from '@prisma/client';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';

@Injectable()
export class BoardReader {
  constructor(
    private readonly txHost: TransactionHost<TransactionalAdapterPrisma>,
  ) {}

  async findOneById(boardId: string) {
    return await this.txHost.tx.board.findUnique({
      where: { id: boardId },
      select: {
        id: true,
        title: true,
        ownerId: true,
        linkPermission: true,
        maxMembers: true,
        lastSeq: true,
      },
    });
  }

  async findUserMember(boardId: string, userId: string) {
    return await this.txHost.tx.boardMember.findUnique({
      where: { boardId_userId: { boardId, userId } },
      select: { id: true, permission: true },
    });
  }

  async findMember(boardId: string, memberId: string) {
    return await this.txHost.tx.boardMember.findFirst({
      where: { id: memberId, boardId },
      select: { id: true, userId: true, name: true, permission: true },
    });
  }

  async findGuestMember(boardId: string, memberId: string) {
    return await this.txHost.tx.boardMember.findFirst({
      // 이름이 없는 행은 탈퇴한 사용자의 흔적이라 게스트로 되돌아갈 수 없다.
      where: { id: memberId, boardId, userId: null, name: { not: null } },
      select: { id: true, name: true },
    });
  }

  async findUser(userId: string) {
    return await this.txHost.tx.user.findUnique({
      where: { id: userId },
      select: { id: true, name: true, image: true, url: true },
    });
  }

  async countOwnedBoards(userId: string) {
    return await this.txHost.tx.board.count({ where: { ownerId: userId } });
  }

  /** 소유자와, 획을 하나라도 그린 참여자. 탈퇴한 사용자의 행(userId·name 모두 null)은 뺀다. */
  async findParticipants(boardId: string, ownerId: string) {
    return await this.txHost.tx.boardMember.findMany({
      where: {
        boardId,
        OR: [{ userId: ownerId }, { strokes: { some: {} } }],
        NOT: { userId: null, name: null },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        userId: true,
        name: true,
        user: { select: { name: true, image: true, url: true } },
      },
    });
  }

  async findInvitedUsers(boardId: string, ownerId: string) {
    return await this.txHost.tx.boardMember.findMany({
      where: {
        boardId,
        permission: { not: null },
        userId: { not: ownerId },
        user: { isNot: null },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        user: { select: { id: true, name: true, image: true, url: true } },
      },
    });
  }

  /**
   * 내가 참여자로 있는 보드 중 지금 들어갈 수 있는 것. 최근에 들어간 순서.
   * 권한 판단은 BoardService.getPermission과 같아야 한다.
   */
  async findMyBoards(
    userId: string,
    after: { visitedAt: Date; id: string } | null,
    size: number,
  ) {
    const and: Prisma.BoardMemberWhereInput[] = [
      {
        OR: [
          { permission: { not: null } },
          { board: { ownerId: userId } },
          { board: { linkPermission: BoardLinkPermission.EDIT } },
        ],
      },
    ];
    if (after) {
      and.push({
        OR: [
          { visitedAt: { lt: after.visitedAt } },
          { visitedAt: after.visitedAt, id: { lt: after.id } },
        ],
      });
    }
    return await this.txHost.tx.boardMember.findMany({
      where: { userId, AND: and },
      orderBy: [{ visitedAt: 'desc' }, { id: 'desc' }],
      take: size,
      select: {
        id: true,
        visitedAt: true,
        board: {
          select: {
            id: true,
            title: true,
            ownerId: true,
            updatedAt: true,
            thumbnail: true,
            owner: { select: { id: true, name: true, image: true, url: true } },
          },
        },
      },
    });
  }

  /** 보드별로 획을 하나라도 그린 참여자(탈퇴한 사용자 제외) */
  async findDrawers(boardIds: string[]) {
    if (boardIds.length === 0) return [];
    return await this.txHost.tx.boardMember.findMany({
      where: {
        boardId: { in: boardIds },
        strokes: { some: {} },
        NOT: { userId: null, name: null },
      },
      select: { boardId: true, userId: true },
    });
  }
}
