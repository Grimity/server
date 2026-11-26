import { HttpException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { BoardLinkPermission, BoardMemberPermission } from '@prisma/client';
import { randomInt, randomUUID } from 'crypto';
import { RedisService } from 'src/database/redis/redis.service';
import { S3Service } from 'src/infrastructure/s3/s3.service';
import { getImageUrl } from 'src/shared/util/get-image-url';
import { IdResponse } from 'src/shared/response/id.response';
import { DEFAULT_BOARD_MAX_MEMBERS } from './board-limits';
import { BoardRealtimeService } from './board-realtime.service';
import { BoardStrokeService } from './board-stroke.service';
import { BoardTokenClaims, BoardTokenService } from './board-token.service';
import type { BoardChange } from './board.protocol';
import {
  BoardThumbnailUploadUrlRequest,
  UpdateBoardRequest,
  UpdateBoardThumbnailRequest,
} from './dto/board.request';
import {
  BoardInvitesResponse,
  BoardMemberResponse,
  BoardParticipantsResponse,
  BoardPermission,
  BoardSettingsResponse,
  BoardSnapshotResponse,
  BoardThumbnailUploadUrlResponse,
  JoinBoardResponse,
  MyBoardsResponse,
} from './dto/board.response';
import { createGuestName } from './guest-name';
import { BoardReader } from './repository/board.reader';
import { BoardWriter } from './repository/board.writer';

const GUEST_NAME_ATTEMPTS = 5;
const DEFAULT_BOARD_TITLE = '새 그리미티 보드';
const MY_BOARDS_DEFAULT_SIZE = 20;
/** 보드 웹이 만드는 썸네일 크기(정사각형) */
const BOARD_THUMBNAIL_SIZE = 480;
/**
 * 보드당 썸네일 업로드 간격. 여러 명이 그려도 이 간격에 한 번만 업로드 주소를 내준다.
 * 서버가 여러 대여도 같은 Redis 키로 판단한다.
 */
const BOARD_THUMBNAIL_INTERVAL_MS = 2 * 60_000;
const thumbnailGateKey = (boardId: string) => `board:${boardId}:thumbnail`;

type JoinableBoard = {
  id: string;
  title: string;
  ownerId: string;
  linkPermission: BoardLinkPermission;
  maxMembers: number | null;
};

export type BoardConnection = {
  permission: BoardPermission;
  isOwner: boolean;
  maxMembers: number;
};

@Injectable()
export class BoardService {
  private readonly defaultMaxMembers: number;

  constructor(
    config: ConfigService,
    private readonly boardReader: BoardReader,
    private readonly boardWriter: BoardWriter,
    private readonly boardToken: BoardTokenService,
    private readonly boardStroke: BoardStrokeService,
    private readonly realtime: BoardRealtimeService,
    private readonly txHost: TransactionHost<TransactionalAdapterPrisma>,
    private readonly s3: S3Service,
    private readonly redis: RedisService,
  ) {
    const configured = Number(config.get<string>('BOARD_MAX_MEMBERS'));
    this.defaultMaxMembers =
      Number.isInteger(configured) && configured > 0
        ? configured
        : DEFAULT_BOARD_MAX_MEMBERS;
  }

  /** 제목은 "새 그리미티 보드 N". N은 이 사용자가 만든 보드 수 + 1(지운 보드가 있으면 겹칠 수 있다). */
  async create(userId: string): Promise<IdResponse> {
    const count = await this.boardReader.countOwnedBoards(userId);
    return await this.boardWriter.create(
      userId,
      `${DEFAULT_BOARD_TITLE} ${count + 1}`,
    );
  }

  async getMyBoards(
    userId: string,
    cursor: string | undefined,
    size = MY_BOARDS_DEFAULT_SIZE,
  ): Promise<MyBoardsResponse> {
    const rows = await this.boardReader.findMyBoards(
      userId,
      parseMyBoardsCursor(cursor),
      size,
    );
    const drawers = await this.boardReader.findDrawers(
      rows.map((row) => row.board.id),
    );
    const last = rows.length === size ? rows[rows.length - 1] : null;
    return {
      nextCursor: last ? `${last.visitedAt.toISOString()}_${last.id}` : null,
      boards: rows.map(({ board }) => ({
        id: board.id,
        title: board.title,
        isOwner: board.ownerId === userId,
        owner: {
          id: board.owner.id,
          name: board.owner.name,
          image: getImageUrl(board.owner.image),
          url: board.owner.url,
        },
        otherParticipantCount: drawers.filter(
          (drawer) =>
            drawer.boardId === board.id && drawer.userId !== board.ownerId,
        ).length,
        updatedAt: board.updatedAt,
        thumbnail: getImageUrl(board.thumbnail),
      })),
    };
  }

  /** 보드 정보 화면의 참여자. 게스트도 보므로 보드 토큰으로 인증한다. */
  async getParticipants(
    boardId: string,
    token: string | undefined,
  ): Promise<BoardParticipantsResponse> {
    await this.verifyBoardToken(boardId, token);
    const board = await this.boardReader.findOneById(boardId);
    if (!board) {
      throw new HttpException('BOARD', 404);
    }
    const rows = await this.boardReader.findParticipants(
      boardId,
      board.ownerId,
    );
    const participants = rows.map((row) => ({
      id: row.id,
      userId: row.userId,
      type: row.userId ? ('USER' as const) : ('GUEST' as const),
      name: row.user?.name ?? row.name ?? '',
      image: getImageUrl(row.user?.image ?? null),
      url: row.user?.url ?? null,
      isOwner: row.userId === board.ownerId,
    }));
    // 소유자를 맨 앞에 둔다.
    participants.sort((a, b) => Number(b.isOwner) - Number(a.isOwner));
    return { participants };
  }

  /**
   * 제목·링크 권한 바꾸기(소유자만). 접속 중인 참여자에게 알리고,
   * 링크 권한을 NONE으로 바꾸면 초대받지 않은 참여자를 내보낸다.
   */
  async update(
    boardId: string,
    userId: string,
    { title, linkPermission }: UpdateBoardRequest,
  ): Promise<BoardSettingsResponse> {
    const board = await this.getOwnedBoard(boardId, userId);
    const updated =
      title === undefined && linkPermission === undefined
        ? {
            id: board.id,
            title: board.title,
            linkPermission: board.linkPermission,
          }
        : await this.boardWriter.update(boardId, { title, linkPermission });

    if (
      updated.title !== board.title ||
      updated.linkPermission !== board.linkPermission
    ) {
      this.realtime.emitUpdated(boardId, {
        title: updated.title,
        linkPermission: updated.linkPermission,
      });
    }
    if (
      board.linkPermission === BoardLinkPermission.EDIT &&
      updated.linkPermission === BoardLinkPermission.NONE
    ) {
      await this.disconnectUninvited(boardId, board.ownerId);
    }
    return updated;
  }

  /**
   * 썸네일 업로드 URL. 참여자 누구나(게스트 포함) 그린 뒤에 올리므로 보드 토큰으로 인증한다.
   * 보드당 BOARD_THUMBNAIL_INTERVAL_MS에 한 번만 내주고, 그 사이 요청은 남은 시간과 함께 건너뛴다.
   * 떠나는 참여자의 마지막 그림(leaving)은 제한 없이 받고, 간격을 다시 센다.
   */
  async createThumbnailUploadUrl(
    boardId: string,
    token: string | undefined,
    { leaving = false }: BoardThumbnailUploadUrlRequest,
  ): Promise<BoardThumbnailUploadUrlResponse> {
    await this.verifyBoardToken(boardId, token);
    const key = thumbnailGateKey(boardId);
    const client = this.redis.pubClient;
    if (leaving) {
      await client.set(key, '1', 'PX', BOARD_THUMBNAIL_INTERVAL_MS);
    } else {
      const acquired = await client.set(
        key,
        '1',
        'PX',
        BOARD_THUMBNAIL_INTERVAL_MS,
        'NX',
      );
      if (acquired !== 'OK') {
        const ttl = await client.pttl(key);
        return {
          skipped: true,
          // 키가 막 만료됐으면(-2) 바로 다시 요청해도 된다.
          retryAfterMs: ttl > 0 ? ttl : 0,
          uploadUrl: null,
          imageName: null,
        };
      }
    }
    const size = BOARD_THUMBNAIL_SIZE;
    const imageName = `v2/board-thumbnail/${boardId}/${randomUUID()}_${size}x${size}.webp`;
    return {
      skipped: false,
      retryAfterMs: null,
      uploadUrl: await this.s3.createImageUploadUrl(imageName),
      imageName,
    };
  }

  /** 올린 썸네일을 보드에 연결한다. 더 오래된 변경을 담은 썸네일이면 무시한다. */
  async setThumbnail(
    boardId: string,
    token: string | undefined,
    { imageName, seq }: UpdateBoardThumbnailRequest,
  ): Promise<void> {
    await this.verifyBoardToken(boardId, token);
    if (
      imageName !== null &&
      !imageName.startsWith(`v2/board-thumbnail/${boardId}/`)
    ) {
      throw new HttpException('BOARD_THUMBNAIL', 400);
    }
    const board = await this.boardReader.findOneById(boardId);
    if (!board) {
      throw new HttpException('BOARD', 404);
    }
    if (seq > board.lastSeq) {
      throw new HttpException('BOARD_THUMBNAIL_SEQ', 400);
    }
    await this.boardWriter.setThumbnail(boardId, imageName, seq);
  }

  async delete(boardId: string, userId: string): Promise<void> {
    await this.getOwnedBoard(boardId, userId);
    await this.boardWriter.delete(boardId);
    // 다시 입장하다 404를 받아 "보드를 찾을 수 없어요"를 보여 준다.
    await this.realtime.disconnectWhere(boardId, () => true);
  }

  async getInvites(
    boardId: string,
    userId: string,
  ): Promise<BoardInvitesResponse> {
    const board = await this.getOwnedBoard(boardId, userId);
    const rows = await this.boardReader.findInvitedUsers(
      boardId,
      board.ownerId,
    );
    return {
      users: rows.flatMap(({ user }) =>
        user
          ? [
              {
                id: user.id,
                name: user.name,
                image: getImageUrl(user.image),
                url: user.url,
              },
            ]
          : [],
      ),
    };
  }

  async invite(
    boardId: string,
    userId: string,
    targetUserId: string,
  ): Promise<void> {
    const board = await this.getOwnedBoard(boardId, userId);
    if (targetUserId === board.ownerId) {
      throw new HttpException('BOARD_OWNER', 400);
    }
    if (!(await this.boardReader.findUser(targetUserId))) {
      throw new HttpException('USER', 404);
    }
    await this.boardWriter.invite(boardId, targetUserId);
  }

  async revokeInvite(
    boardId: string,
    userId: string,
    targetUserId: string,
  ): Promise<void> {
    const board = await this.getOwnedBoard(boardId, userId);
    if (targetUserId === board.ownerId) {
      throw new HttpException('BOARD_OWNER', 400);
    }
    const revoked = await this.boardWriter.revokeInvite(boardId, targetUserId);
    if (revoked && board.linkPermission === BoardLinkPermission.NONE) {
      await this.realtime.disconnectWhere(
        boardId,
        (socket) => socket.data.member.userId === targetUserId,
      );
    }
  }

  async join(
    boardId: string,
    userId: string | null,
    previousToken?: string,
  ): Promise<JoinBoardResponse> {
    const board = await this.boardReader.findOneById(boardId);
    if (!board) {
      throw new HttpException('BOARD', 404);
    }

    const userMember = userId
      ? await this.boardReader.findUserMember(boardId, userId)
      : null;
    const permission = this.getPermission(
      board,
      userId,
      userMember?.permission ?? null,
    );
    if (!permission) {
      // 비로그인 사용자는 로그인하면 초대받은 계정으로 입장할 수 있다.
      throw new HttpException('BOARD_ACCESS', userId ? 403 : 401);
    }
    await this.assertSeat(
      board,
      userId,
      userMember?.id ?? null,
      this.getPreviousGuestId(boardId, previousToken),
    );

    if (!userId) {
      const member = await this.getGuestMember(boardId, previousToken);
      return this.toJoinResponse(board, permission, member, null);
    }
    // 게스트를 먼저 연결해야 사용자 행이 없을 때 게스트 행을 그대로 이어받는다.
    const claimedGuestId = await this.claimGuest(
      boardId,
      userId,
      previousToken,
    );
    const member = await this.getUserMember(boardId, userId);
    return this.toJoinResponse(board, permission, member, claimedGuestId);
  }

  // 소켓 연결 때 토큰 발급 이후 바뀐 것이 없는지 다시 확인한다.
  async verifyConnection(claims: BoardTokenClaims): Promise<BoardConnection> {
    const board = await this.boardReader.findOneById(claims.boardId);
    if (!board) {
      throw new HttpException('BOARD', 404);
    }

    // 게스트가 계정에 연결되면 게스트 행이 지워지거나 사용자 행으로 바뀐다.
    // 바뀐 행을 예전 게스트 토큰으로 쓰지 못하게 userId까지 비교한다.
    const member = await this.boardReader.findMember(
      claims.boardId,
      claims.memberId,
    );
    // 탈퇴한 사용자의 행(userId·name 모두 null)도 다시 쓰지 못한다.
    if (
      !member ||
      member.userId !== claims.userId ||
      (member.userId === null && member.name === null)
    ) {
      throw new HttpException('BOARD_MEMBER', 401);
    }

    const permission = this.getPermission(
      board,
      member.userId,
      member.permission,
    );
    if (!permission) {
      throw new HttpException('BOARD_ACCESS', 403);
    }
    return {
      permission,
      isOwner: this.isOwner(board, member.userId),
      maxMembers: this.maxMembersOf(board),
    };
  }

  /** 스냅샷은 게스트도 받아야 하므로 로그인 대신 보드 토큰으로 인증하고, 권한은 DB로 다시 확인한다. */
  async getSnapshot(
    boardId: string,
    token: string | undefined,
    cursor: number,
  ): Promise<BoardSnapshotResponse> {
    await this.verifyBoardToken(boardId, token);
    return await this.boardStroke.getSnapshot(boardId, cursor);
  }

  private async verifyBoardToken(boardId: string, token: string | undefined) {
    const claims = this.boardToken.verify(token);
    if (!claims || claims.boardId !== boardId) {
      throw new HttpException('BOARD_TOKEN', 401);
    }
    return await this.verifyConnection(claims);
  }

  private async getOwnedBoard(boardId: string, userId: string) {
    const board = await this.boardReader.findOneById(boardId);
    if (!board) {
      throw new HttpException('BOARD', 404);
    }
    if (board.ownerId !== userId) {
      throw new HttpException('BOARD_OWNER', 403);
    }
    return board;
  }

  /** 링크 권한이 NONE이 되면 소유자와 초대받은 사람만 남긴다. */
  private async disconnectUninvited(boardId: string, ownerId: string) {
    const invited = await this.boardReader.findInvitedUsers(boardId, ownerId);
    const allowed = new Set<string>([ownerId]);
    for (const { user } of invited) if (user) allowed.add(user.id);
    await this.realtime.disconnectWhere(
      boardId,
      (socket) =>
        socket.data.member.userId === null ||
        !allowed.has(socket.data.member.userId),
    );
  }

  private isOwner(board: JoinableBoard, userId: string | null) {
    return userId !== null && board.ownerId === userId;
  }

  private maxMembersOf(board: JoinableBoard) {
    return board.maxMembers ?? this.defaultMaxMembers;
  }

  // 이미 접속 중인 참여자(다른 탭)는 자리를 차지하고 있으므로 통과한다. 소유자는 항상 들어올 수 있다.
  private async assertSeat(
    board: JoinableBoard,
    userId: string | null,
    userMemberId: string | null,
    guestMemberId: string | null,
  ) {
    if (this.isOwner(board, userId)) return;
    const online = await this.realtime.onlineMemberIds(board.id);
    const seated =
      (userMemberId !== null && online.has(userMemberId)) ||
      (guestMemberId !== null && online.has(guestMemberId));
    if (!seated && online.size >= this.maxMembersOf(board)) {
      throw new HttpException('BOARD_FULL', 409);
    }
  }

  // 참여자 행이 있다고 권한이 있는 것은 아니다. 권한은 여기서만 판단한다.
  private getPermission(
    board: JoinableBoard,
    userId: string | null,
    memberPermission: BoardMemberPermission | null,
  ): BoardPermission | null {
    if (userId && board.ownerId === userId) return 'EDIT';
    if (memberPermission) return memberPermission;
    if (board.linkPermission === BoardLinkPermission.EDIT) return 'EDIT';
    return null;
  }

  private async getUserMember(
    boardId: string,
    userId: string,
  ): Promise<BoardMemberResponse> {
    const user = await this.boardReader.findUser(userId);
    if (!user) {
      throw new HttpException('USER', 401);
    }
    const { id } = await this.boardWriter.upsertUserMember(boardId, userId);
    return {
      id,
      userId,
      type: 'USER',
      name: user.name,
      image: getImageUrl(user.image),
      url: user.url,
    };
  }

  private async getGuestMember(
    boardId: string,
    previousToken?: string,
  ): Promise<BoardMemberResponse> {
    // 만료된 토큰도 서명이 유효하면 같은 게스트로 본다. 권한은 위에서 다시 판단했다.
    // 계정에 연결된 게스트는 다시 게스트로 쓰지 않는다.
    const previousGuestId = this.getPreviousGuestId(boardId, previousToken);
    const guest =
      (previousGuestId &&
        (await this.boardReader.findGuestMember(boardId, previousGuestId))) ||
      (await this.createGuestMember(boardId));
    return {
      id: guest.id,
      userId: null,
      type: 'GUEST',
      name: guest.name ?? '',
      image: null,
      url: null,
    };
  }

  private async createGuestMember(boardId: string) {
    // 보드 안에서 이름이 겹치면 다시 뽑고, 그래도 겹치면 숫자를 붙인다.
    for (let attempt = 0; attempt < GUEST_NAME_ATTEMPTS * 2; attempt++) {
      const name =
        attempt < GUEST_NAME_ATTEMPTS
          ? createGuestName()
          : `${createGuestName()} ${randomInt(1000, 10000)}`;
      const guest = await this.boardWriter.createGuestMember(boardId, name);
      if (guest) return guest;
    }
    throw new Error('Failed to create a unique board guest name');
  }

  private async claimGuest(
    boardId: string,
    userId: string,
    previousToken?: string,
  ): Promise<string | null> {
    const guestId = this.getPreviousGuestId(boardId, previousToken);
    if (!guestId) return null;
    // 이 보드에 사용자 행이 없으면 게스트 행을 사용자 행으로 바꿔 그대로 잇는다.
    if (await this.boardWriter.convertGuestToUser(boardId, guestId, userId)) {
      return guestId;
    }
    // 이미 사용자 행이 있으면 게스트의 획을 옮기고 게스트 행을 지운다.
    const change = await this.mergeGuest(boardId, guestId, userId);
    if (!change) return null;
    // 커밋된 뒤에 알린다. 게스트로 붙어 있던 다른 탭은 다시 입장해 새 신원을 받는다.
    this.realtime.emitChange(boardId, change);
    await this.realtime.disconnectMember(boardId, guestId);
    return guestId;
  }

  private async mergeGuest(
    boardId: string,
    guestId: string,
    userId: string,
  ): Promise<BoardChange | null> {
    return await this.txHost.withTransaction(async () => {
      // 같은 게스트를 동시에 합쳐도 하나만 진행되도록 잠근 뒤에 확인한다.
      await this.boardStroke.lock(boardId);
      const guest = await this.boardReader.findGuestMember(boardId, guestId);
      const userMember = await this.boardReader.findUserMember(boardId, userId);
      if (!guest || !userMember) return null;
      const change = await this.boardStroke.merge(
        boardId,
        guestId,
        userMember.id,
      );
      await this.boardWriter.deleteGuestMember(boardId, guestId);
      return change;
    });
  }

  private getPreviousGuestId(
    boardId: string,
    previousToken?: string,
  ): string | null {
    const previous = this.boardToken.verify(previousToken, true);
    if (previous?.boardId !== boardId || previous.type !== 'GUEST') return null;
    return previous.memberId;
  }

  private toJoinResponse(
    board: JoinableBoard,
    permission: BoardPermission,
    member: BoardMemberResponse,
    claimedGuestId: string | null,
  ): JoinBoardResponse {
    return {
      id: board.id,
      title: board.title,
      permission,
      linkPermission: board.linkPermission,
      isOwner: member.userId !== null && board.ownerId === member.userId,
      member,
      claimedGuestId,
      boardToken: this.boardToken.issue({
        boardId: board.id,
        memberId: member.id,
        userId: member.userId,
        type: member.type,
        name: member.name,
        image: member.image,
        url: member.url,
        permission,
      }),
    };
  }
}

/** "{visitedAt ISO}_{BoardMember.id}". 형식이 틀리면 400 */
function parseMyBoardsCursor(
  cursor: string | undefined,
): { visitedAt: Date; id: string } | null {
  if (!cursor) return null;
  const at = cursor.lastIndexOf('_');
  const visitedAt = new Date(cursor.slice(0, at));
  const id = cursor.slice(at + 1);
  if (at < 0 || Number.isNaN(visitedAt.getTime()) || !UUID_PATTERN.test(id)) {
    throw new HttpException('CURSOR', 400);
  }
  return { visitedAt, id };
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
