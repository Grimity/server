import { INestApplication, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { ClsPluginTransactional } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { createHmac, randomUUID } from 'crypto';
import { ClsModule } from 'nestjs-cls';
import { io, Socket } from 'socket.io-client';
import * as request from 'supertest';
import { globalPipe } from 'src/core/pipe/global.pipe';
import { PrismaModule } from 'src/database/prisma/prisma.module';
import { PrismaService } from 'src/database/prisma/prisma.service';
import { RedisService } from 'src/database/redis/redis.service';
import { S3Service } from 'src/infrastructure/s3/s3.service';
import { TypedEventEmitter } from 'src/infrastructure/event/typed-event-emitter';
import { WebSessionService } from 'src/module/auth/web-session.service';
import { BoardGatewayModule } from 'src/module/board/board-gateway.module';
import type { BoardUpdated } from 'src/module/board/board.protocol';

/**
 * 보드 관리 API(목록·참여자·설정·초대·삭제). 실제 Postgres와 Redis에 붙여 확인한다.
 * 테스트마다 자기 사용자·보드만 만들고 끝나면 그것만 지운다.
 */
describe('보드 관리', () => {
  let app: INestApplication;
  let redisService: RedisService;
  let prisma: PrismaService;
  let url: string;
  const sockets: Socket[] = [];
  const createdUsers: string[] = [];
  const jwtSecret = 'board-test-secret';
  const boardSecret = createHmac('sha256', jwtSecret)
    .update('grimity:board:v1')
    .digest('hex');
  const jwt = new JwtService({ secret: jwtSecret });
  const authenticateRequest = jest.fn();
  const readCookie = jest.fn();
  // 실제 S3에 서명하지 않는다.
  const createImageUploadUrl = jest.fn(
    (key: string) => `https://s3.test/${key}?signed`,
  );

  type Member = {
    id: string;
    userId: string | null;
    type: 'USER' | 'GUEST';
    name: string;
  };

  const http = () => request(app.getHttpServer());
  const auth = (userId: string) => `Bearer ${jwt.sign({ id: userId })}`;

  // 사용자 이름은 유니크라 표시용 이름 뒤에 ID 일부를 붙인다.
  const nameOf = (label: string, id: string) => `${label}-${id.slice(0, 8)}`;

  const createUser = async (label = 'user') => {
    const id = randomUUID();
    const name = nameOf(label, id);
    createdUsers.push(id);
    await prisma.user.create({
      data: {
        id,
        url: `board_${id.slice(0, 8)}`,
        provider: 'test',
        providerId: id,
        email: `${id}@test.local`,
        name,
      },
    });
    return id;
  };

  const createBoard = async (
    data: { linkPermission?: 'NONE' | 'EDIT' } = {},
  ) => {
    const ownerId = await createUser('보드주인');
    const board = await prisma.board.create({ data: { ownerId, ...data } });
    const member = await prisma.boardMember.create({
      data: { boardId: board.id, userId: ownerId, permission: 'EDIT' },
    });
    const owner: Member = {
      id: member.id,
      userId: ownerId,
      type: 'USER',
      name: nameOf('보드주인', ownerId),
    };
    return { boardId: board.id, ownerId, owner };
  };

  const addUserMember = async (
    boardId: string,
    data: { permission?: 'EDIT'; visitedAt?: Date } = {},
  ): Promise<Member> => {
    const userId = await createUser('참여자');
    const member = await prisma.boardMember.create({
      data: { boardId, userId, ...data },
    });
    return {
      id: member.id,
      userId,
      type: 'USER',
      name: nameOf('참여자', userId),
    };
  };

  const addGuest = async (boardId: string): Promise<Member> => {
    const name = `게스트 ${randomUUID().slice(0, 8)}`;
    const member = await prisma.boardMember.create({ data: { boardId, name } });
    return { id: member.id, userId: null, type: 'GUEST', name };
  };

  let seq = 0;
  const draw = async (boardId: string, member: Member) => {
    seq += 1;
    await prisma.boardStroke.create({
      data: {
        boardId,
        id: randomUUID(),
        seq,
        authorId: member.id,
        v: 1,
        tool: 'PEN',
        brushId: 'round',
        brushVersion: 1,
        color: '#000000',
        size: 4,
        channels: ['x', 'y'],
        points: [0, 0],
      },
    });
  };

  const tokenOf = (boardId: string, member: Member) =>
    jwt.sign(
      {
        purpose: 'board',
        boardId,
        memberId: member.id,
        userId: member.userId,
        type: member.type,
        name: member.name,
        image: null,
        url: null,
        permission: 'EDIT',
      },
      { secret: boardSecret, algorithm: 'HS256', expiresIn: 60 * 60 },
    );

  const connect = async (boardId: string, member: Member) => {
    const socket = io(url, {
      auth: { boardToken: tokenOf(boardId, member), protocol: 1 },
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
    });
    sockets.push(socket);
    const updates: BoardUpdated[] = [];
    socket.on('board:updated', (payload: BoardUpdated) =>
      updates.push(payload),
    );
    await new Promise<void>((resolve, reject) => {
      socket.once('hello', () => resolve());
      socket.once('connect_error', reject);
    });
    return { socket, updates };
  };

  const until = async (check: () => boolean, ms = 3000) => {
    const deadline = Date.now() + ms;
    while (!check()) {
      if (Date.now() > deadline) throw new Error('조건을 기다리다 시간 초과');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };

  const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

  beforeAll(async () => {
    process.env.IMAGE_URL = 'https://image.test';
    redisService = new RedisService(
      {
        get: (key: string) =>
          key === 'REDIS_HOST'
            ? (process.env.REDIS_HOST ?? 'localhost')
            : undefined,
      } as ConfigService,
      { emit: jest.fn() } as unknown as TypedEventEmitter,
    );
    const module = await Test.createTestingModule({
      imports: [
        PrismaModule,
        ClsModule.forRoot({
          global: true,
          plugins: [
            new ClsPluginTransactional({
              imports: [PrismaModule],
              adapter: new TransactionalAdapterPrisma({
                prismaInjectionToken: PrismaService,
              }),
            }),
          ],
        }),
        BoardGatewayModule,
      ],
      providers: [globalPipe],
    })
      .overrideProvider(S3Service)
      .useValue({ createImageUploadUrl })
      .useMocker((token) => {
        if (token === JwtService) return jwt;
        if (token === ConfigService) {
          return { getOrThrow: () => jwtSecret, get: () => undefined };
        }
        if (token === RedisService) return redisService;
        if (token === WebSessionService) {
          return { authenticateRequest, readCookie };
        }
      })
      .compile();
    app = module.createNestApplication();
    await app.listen(0);
    prisma = module.get(PrismaService);
    url = `${await app.getUrl()}/boards`.replace('[::1]', 'localhost');
  });

  beforeEach(() => {
    authenticateRequest.mockReset();
    readCookie.mockReset();
    authenticateRequest.mockRejectedValue(new UnauthorizedException());
  });

  afterEach(async () => {
    sockets.splice(0).forEach((socket) => socket.disconnect());
    await settle();
  });

  afterAll(async () => {
    // 소유자를 지우면 보드·참여자·획이 함께 지워진다.
    await prisma.user.deleteMany({ where: { id: { in: createdUsers } } });
    await app.close();
    for (const client of [redisService.pubClient, redisService.subClient]) {
      if (client.status !== 'end') await client.quit();
    }
  });

  describe('POST /boards', () => {
    it('제목에 내가 만든 보드 수 + 1을 붙인다', async () => {
      const userId = await createUser();
      const titles: string[] = [];
      for (let i = 0; i < 2; i++) {
        const { body } = await http()
          .post('/boards')
          .set('Authorization', auth(userId))
          .expect(201);
        const board = await prisma.board.findUniqueOrThrow({
          where: { id: (body as { id: string }).id },
        });
        titles.push(board.title);
      }
      expect(titles).toEqual(['새 그리미티 보드 1', '새 그리미티 보드 2']);
    });
  });

  describe('POST /boards/:id/join', () => {
    it('링크 권한과 프로필 URL을 돌려주고 방문 시각을 갱신한다', async () => {
      const { boardId } = await createBoard();
      const visitor = await addUserMember(boardId, {
        visitedAt: new Date('2020-01-01T00:00:00Z'),
      });
      const user = await prisma.user.findUniqueOrThrow({
        where: { id: visitor.userId! },
      });

      const { body } = await http()
        .post(`/boards/${boardId}/join`)
        .set('Authorization', auth(visitor.userId!))
        .send({})
        .expect(200);

      expect(body).toMatchObject({
        linkPermission: 'EDIT',
        member: { id: visitor.id, url: user.url },
      });
      const member = await prisma.boardMember.findUniqueOrThrow({
        where: { id: visitor.id },
      });
      expect(member.visitedAt.getTime()).toBeGreaterThan(
        new Date('2020-01-02').getTime(),
      );
    });
  });

  describe('GET /boards', () => {
    it('로그인하지 않으면 401', async () => {
      await http().get('/boards').expect(401);
    });

    it('들어갈 수 있는 보드만 최근에 들어간 순서로 돌려준다', async () => {
      const me = await createUser('나');
      const at = (day: number) => new Date(`2024-01-0${day}T00:00:00Z`);

      // 내가 만든 보드
      const mine = await prisma.board.create({ data: { ownerId: me } });
      await prisma.boardMember.create({
        data: {
          boardId: mine.id,
          userId: me,
          permission: 'EDIT',
          visitedAt: at(1),
        },
      });
      // 링크로 들어간 보드(EDIT)
      const linked = await createBoard();
      await prisma.boardMember.create({
        data: { boardId: linked.boardId, userId: me, visitedAt: at(3) },
      });
      // 초대받은 보드(NONE)
      const invited = await createBoard({ linkPermission: 'NONE' });
      await prisma.boardMember.create({
        data: {
          boardId: invited.boardId,
          userId: me,
          permission: 'EDIT',
          visitedAt: at(2),
        },
      });
      // 링크로 들어갔지만 지금은 막힌 보드
      const closed = await createBoard({ linkPermission: 'NONE' });
      await prisma.boardMember.create({
        data: { boardId: closed.boardId, userId: me, visitedAt: at(4) },
      });

      const { body } = await http()
        .get('/boards')
        .set('Authorization', auth(me))
        .expect(200);

      const boards = (body as { boards: { id: string; isOwner: boolean }[] })
        .boards;
      expect(boards.map((board) => board.id)).toEqual([
        linked.boardId,
        invited.boardId,
        mine.id,
      ]);
      expect(boards.map((board) => board.isOwner)).toEqual([
        false,
        false,
        true,
      ]);
    });

    it('소유자를 뺀, 그림을 그린 참여자 수와 소유자 정보를 담는다', async () => {
      const { boardId, ownerId, owner } = await createBoard();
      const drew = await addUserMember(boardId);
      const guest = await addGuest(boardId);
      await addUserMember(boardId); // 그리지 않은 참여자
      await draw(boardId, owner);
      await draw(boardId, drew);
      await draw(boardId, guest);

      const { body } = await http()
        .get('/boards')
        .set('Authorization', auth(ownerId))
        .expect(200);

      const owned = await prisma.user.findUniqueOrThrow({
        where: { id: ownerId },
      });
      expect(body).toMatchObject({
        nextCursor: null,
        boards: [
          {
            id: boardId,
            isOwner: true,
            owner: { id: ownerId, name: owned.name, url: owned.url },
            otherParticipantCount: 2,
          },
        ],
      });
    });

    it('cursor로 이어서 받는다', async () => {
      const me = await createUser();
      const ids: string[] = [];
      for (let day = 1; day <= 3; day++) {
        const board = await prisma.board.create({ data: { ownerId: me } });
        await prisma.boardMember.create({
          data: {
            boardId: board.id,
            userId: me,
            permission: 'EDIT',
            visitedAt: new Date(`2024-02-0${day}T00:00:00Z`),
          },
        });
        ids.unshift(board.id);
      }

      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const query: Record<string, string | number> = { size: 2 };
        if (cursor) query.cursor = cursor;
        const res = await http()
          .get('/boards')
          .query(query)
          .set('Authorization', auth(me))
          .expect(200);
        const page = res.body as {
          boards: { id: string }[];
          nextCursor: string | null;
        };
        seen.push(...page.boards.map((board) => board.id));
        cursor = page.nextCursor;
      } while (cursor);

      expect(seen).toEqual(ids);
    });

    it('cursor 형식이 틀리면 400', async () => {
      const me = await createUser();
      await http()
        .get('/boards')
        .query({ cursor: 'nope' })
        .set('Authorization', auth(me))
        .expect(400);
    });
  });

  describe('GET /boards/:id/participants', () => {
    it('보드 토큰이 없으면 401', async () => {
      const { boardId } = await createBoard();
      await http().get(`/boards/${boardId}/participants`).expect(401);
    });

    it('소유자를 먼저, 그다음 그림을 그린 참여자를 돌려준다', async () => {
      const { boardId, ownerId, owner } = await createBoard();
      const guest = await addGuest(boardId);
      const drew = await addUserMember(boardId);
      await addUserMember(boardId); // 그리지 않은 참여자
      await draw(boardId, guest);
      await draw(boardId, drew);

      const { body } = await http()
        .get(`/boards/${boardId}/participants`)
        .set('x-board-token', tokenOf(boardId, guest))
        .expect(200);

      const ownerUser = await prisma.user.findUniqueOrThrow({
        where: { id: ownerId },
      });
      expect(body).toEqual({
        participants: [
          {
            id: owner.id,
            userId: ownerId,
            type: 'USER',
            name: ownerUser.name,
            image: null,
            url: ownerUser.url,
            isOwner: true,
          },
          {
            id: guest.id,
            userId: null,
            type: 'GUEST',
            name: guest.name,
            image: null,
            url: null,
            isOwner: false,
          },
          expect.objectContaining({ id: drew.id, isOwner: false }),
        ],
      });
    });

    it('탈퇴한 사용자는 빼고 권한을 잃은 참여자는 403', async () => {
      const { boardId, owner } = await createBoard({ linkPermission: 'NONE' });
      const left = await addUserMember(boardId, { permission: 'EDIT' });
      await draw(boardId, left);
      await prisma.user.delete({ where: { id: left.userId! } });
      const outsider = await addUserMember(boardId);

      const { body } = await http()
        .get(`/boards/${boardId}/participants`)
        .set('x-board-token', tokenOf(boardId, owner))
        .expect(200);
      expect(
        (body as { participants: { id: string }[] }).participants.map(
          (p) => p.id,
        ),
      ).toEqual([owner.id]);

      await http()
        .get(`/boards/${boardId}/participants`)
        .set('x-board-token', tokenOf(boardId, outsider))
        .expect(403);
    });
  });

  describe('PATCH /boards/:id', () => {
    it('소유자가 아니면 403, 보드가 없으면 404', async () => {
      const { boardId } = await createBoard();
      const other = await createUser();
      await http()
        .patch(`/boards/${boardId}`)
        .set('Authorization', auth(other))
        .send({ title: '바꿈' })
        .expect(403);
      await http()
        .patch(`/boards/${randomUUID()}`)
        .set('Authorization', auth(other))
        .send({ title: '바꿈' })
        .expect(404);
    });

    it('제목은 앞뒤 공백을 지우고 1~50자만 받는다', async () => {
      const { boardId, ownerId } = await createBoard();
      // 숫자는 전역 파이프의 암묵적 변환으로 문자열이 되므로 다른 API처럼 받는다.
      for (const title of ['   ', 'a'.repeat(51)]) {
        await http()
          .patch(`/boards/${boardId}`)
          .set('Authorization', auth(ownerId))
          .send({ title })
          .expect(400);
      }
      await http()
        .patch(`/boards/${boardId}`)
        .set('Authorization', auth(ownerId))
        .send({ linkPermission: 'VIEW' })
        .expect(400);

      const { body } = await http()
        .patch(`/boards/${boardId}`)
        .set('Authorization', auth(ownerId))
        .send({ title: '  우리 그림  ' })
        .expect(200);
      expect(body).toEqual({
        id: boardId,
        title: '우리 그림',
        linkPermission: 'EDIT',
      });
    });

    it('접속 중인 참여자에게 board:updated로 알린다', async () => {
      const { boardId, ownerId } = await createBoard();
      const guest = await addGuest(boardId);
      const { updates } = await connect(boardId, guest);

      await http()
        .patch(`/boards/${boardId}`)
        .set('Authorization', auth(ownerId))
        .send({ title: '새 제목' })
        .expect(200);

      await until(() => updates.length === 1);
      expect(updates[0]).toEqual({ title: '새 제목', linkPermission: 'EDIT' });
    });

    it('링크 권한을 NONE으로 바꾸면 소유자·초대받은 사람만 남기고 끊는다', async () => {
      const { boardId, ownerId, owner } = await createBoard();
      const guest = await addGuest(boardId);
      const linked = await addUserMember(boardId);
      const invited = await addUserMember(boardId, { permission: 'EDIT' });
      const connections = {
        owner: await connect(boardId, owner),
        guest: await connect(boardId, guest),
        linked: await connect(boardId, linked),
        invited: await connect(boardId, invited),
      };

      await http()
        .patch(`/boards/${boardId}`)
        .set('Authorization', auth(ownerId))
        .send({ linkPermission: 'NONE' })
        .expect(200);

      await until(
        () =>
          !connections.guest.socket.connected &&
          !connections.linked.socket.connected,
      );
      await settle();
      expect(connections.owner.socket.connected).toBe(true);
      expect(connections.invited.socket.connected).toBe(true);
      expect(connections.owner.updates).toEqual([
        { title: '새 그리미티 보드', linkPermission: 'NONE' },
      ]);

      // 다시 입장하면 거절된다.
      await http()
        .post(`/boards/${boardId}/join`)
        .set('Authorization', auth(linked.userId!))
        .send({})
        .expect(403);
      await http().post(`/boards/${boardId}/join`).send({}).expect(401);
    });
  });

  describe('초대', () => {
    it('소유자만 초대하고, 초대받은 사람은 NONE 보드에 들어온다', async () => {
      const { boardId, ownerId } = await createBoard({
        linkPermission: 'NONE',
      });
      const target = await createUser('초대받음');
      const stranger = await createUser();

      await http()
        .put(`/boards/${boardId}/invites/${target}`)
        .set('Authorization', auth(stranger))
        .expect(403);
      await http()
        .post(`/boards/${boardId}/join`)
        .set('Authorization', auth(target))
        .send({})
        .expect(403);

      for (let i = 0; i < 2; i++) {
        await http()
          .put(`/boards/${boardId}/invites/${target}`)
          .set('Authorization', auth(ownerId))
          .expect(204);
      }

      const { body } = await http()
        .get(`/boards/${boardId}/invites`)
        .set('Authorization', auth(ownerId))
        .expect(200);
      expect(body).toEqual({
        users: [
          {
            id: target,
            name: nameOf('초대받음', target),
            image: null,
            url: `board_${target.slice(0, 8)}`,
          },
        ],
      });

      await http()
        .post(`/boards/${boardId}/join`)
        .set('Authorization', auth(target))
        .send({})
        .expect(200);

      // 초대받은 보드는 들어가기 전에도 목록에 보인다.
      const mine = await http()
        .get('/boards')
        .set('Authorization', auth(target))
        .expect(200);
      expect(
        (mine.body as { boards: { id: string }[] }).boards.map((b) => b.id),
      ).toEqual([boardId]);
    });

    it('링크로 들어왔던 사용자를 초대하면 기존 행에 권한을 준다', async () => {
      const { boardId, ownerId } = await createBoard();
      const linked = await addUserMember(boardId);

      await http()
        .put(`/boards/${boardId}/invites/${linked.userId}`)
        .set('Authorization', auth(ownerId))
        .expect(204);

      const member = await prisma.boardMember.findUniqueOrThrow({
        where: { id: linked.id },
      });
      expect(member.permission).toBe('EDIT');
    });

    it('자기 자신은 400, 없는 사용자는 404', async () => {
      const { boardId, ownerId } = await createBoard();
      await http()
        .put(`/boards/${boardId}/invites/${ownerId}`)
        .set('Authorization', auth(ownerId))
        .expect(400);
      await http()
        .put(`/boards/${boardId}/invites/${randomUUID()}`)
        .set('Authorization', auth(ownerId))
        .expect(404);
      await http()
        .delete(`/boards/${boardId}/invites/${ownerId}`)
        .set('Authorization', auth(ownerId))
        .expect(400);
    });

    it('초대를 취소하면 그림은 남고, NONE 보드면 연결을 끊는다', async () => {
      const { boardId, ownerId } = await createBoard({
        linkPermission: 'NONE',
      });
      const invited = await addUserMember(boardId, { permission: 'EDIT' });
      await draw(boardId, invited);
      const { socket } = await connect(boardId, invited);

      await http()
        .delete(`/boards/${boardId}/invites/${invited.userId}`)
        .set('Authorization', auth(ownerId))
        .expect(204);

      await until(() => !socket.connected);
      const member = await prisma.boardMember.findUniqueOrThrow({
        where: { id: invited.id },
      });
      expect(member.permission).toBeNull();
      expect(await prisma.boardStroke.count({ where: { boardId } })).toBe(1);
    });
  });

  describe('DELETE /boards/:id', () => {
    it('소유자만 지우고, 접속 중인 참여자를 끊는다', async () => {
      const { boardId, ownerId } = await createBoard();
      const guest = await addGuest(boardId);
      await draw(boardId, guest);
      const { socket } = await connect(boardId, guest);
      const other = await createUser();

      await http()
        .delete(`/boards/${boardId}`)
        .set('Authorization', auth(other))
        .expect(403);

      await http()
        .delete(`/boards/${boardId}`)
        .set('Authorization', auth(ownerId))
        .expect(204);

      await until(() => !socket.connected);
      expect(await prisma.board.findUnique({ where: { id: boardId } })).toBe(
        null,
      );
      expect(await prisma.boardStroke.count({ where: { boardId } })).toBe(0);
      await http().post(`/boards/${boardId}/join`).send({}).expect(404);
    });
  });
  describe('썸네일', () => {
    const uploadUrl = (boardId: string, member: Member) =>
      http()
        .post(`/boards/${boardId}/thumbnail/upload-url`)
        .set('x-board-token', tokenOf(boardId, member));
    const save = (boardId: string, member: Member, body: object) =>
      http()
        .put(`/boards/${boardId}/thumbnail`)
        .set('x-board-token', tokenOf(boardId, member))
        .send(body);

    it('보드 토큰이 있어야 업로드 URL을 주고, 이름은 이 보드 아래다', async () => {
      const { boardId } = await createBoard();
      const guest = await addGuest(boardId);
      await http().post(`/boards/${boardId}/thumbnail/upload-url`).expect(401);

      const { body } = await uploadUrl(boardId, guest).expect(200);
      const { imageName, uploadUrl: url } = body as {
        imageName: string;
        uploadUrl: string;
      };
      expect(imageName).toMatch(
        new RegExp(
          `^v2/board-thumbnail/${boardId}/[0-9a-f-]{36}_480x480\\.webp$`,
        ),
      );
      expect(url).toBe(`https://s3.test/${imageName}?signed`);
    });

    it('보드당 2분에 한 번만 주소를 주고, 떠날 때는 제한 없이 준다', async () => {
      const { boardId, owner } = await createBoard();
      const guest = await addGuest(boardId);

      const first = await uploadUrl(boardId, owner).expect(200);
      expect(first.body).toMatchObject({ skipped: false, retryAfterMs: null });

      // 다른 참여자도 2분 안에는 건너뛴다.
      const second = await uploadUrl(boardId, guest).expect(200);
      const skipped = second.body as {
        skipped: boolean;
        retryAfterMs: number;
        uploadUrl: string | null;
      };
      expect(skipped).toMatchObject({ skipped: true, uploadUrl: null });
      expect(skipped.retryAfterMs).toBeGreaterThan(110_000);
      expect(skipped.retryAfterMs).toBeLessThanOrEqual(120_000);

      const leaving = await uploadUrl(boardId, guest)
        .send({ leaving: true })
        .expect(200);
      expect(leaving.body).toMatchObject({ skipped: false });
      expect((leaving.body as { uploadUrl: string }).uploadUrl).toContain(
        `v2/board-thumbnail/${boardId}/`,
      );
    });

    it('더 최근 변경을 담은 썸네일만 저장하고, 목록에 URL로 보여 준다', async () => {
      const { boardId, ownerId, owner } = await createBoard();
      await prisma.board.update({
        where: { id: boardId },
        data: { lastSeq: 5 },
      });
      const before = await prisma.board.findUniqueOrThrow({
        where: { id: boardId },
      });
      const name = () =>
        `v2/board-thumbnail/${boardId}/${randomUUID()}_480x480.webp`;
      const first = name();
      const older = name();

      await save(boardId, owner, { imageName: first, seq: 4 }).expect(204);
      await save(boardId, owner, { imageName: older, seq: 3 }).expect(204);

      const board = await prisma.board.findUniqueOrThrow({
        where: { id: boardId },
      });
      expect(board).toMatchObject({ thumbnail: first, thumbnailSeq: 4 });
      // 썸네일만 바뀐 것은 "마지막 수정"이 아니다.
      expect(board.updatedAt).toEqual(before.updatedAt);

      const { body } = await http()
        .get('/boards')
        .set('Authorization', auth(ownerId))
        .expect(200);
      expect(
        (body as { boards: { thumbnail: string | null }[] }).boards[0]
          .thumbnail,
      ).toBe(`https://image.test/${first}`);

      // 그림을 모두 지웠으면 null로 비운다.
      await save(boardId, owner, { imageName: null, seq: 5 }).expect(204);
      expect(
        (await prisma.board.findUniqueOrThrow({ where: { id: boardId } }))
          .thumbnail,
      ).toBeNull();
    });

    it('다른 보드의 이름, 형식이 틀린 이름, 보드보다 앞선 seq는 400', async () => {
      const { boardId, owner } = await createBoard();
      const other = await createBoard();
      await prisma.board.update({
        where: { id: boardId },
        data: { lastSeq: 2 },
      });

      await save(boardId, owner, {
        imageName: `v2/board-thumbnail/${other.boardId}/${randomUUID()}_480x480.webp`,
        seq: 1,
      }).expect(400);
      await save(boardId, owner, {
        imageName: `v2/feed/${randomUUID()}_480x480.webp`,
        seq: 1,
      }).expect(400);
      await save(boardId, owner, {
        imageName: `v2/board-thumbnail/${boardId}/${randomUUID()}_480x480.webp`,
        seq: 3,
      }).expect(400);
    });
  });
});
