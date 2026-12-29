import { INestApplication } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { AppModule } from 'src/app.module';
import { PrismaService } from 'src/database/prisma/prisma.service';
import { RedisService } from 'src/database/redis/redis.service';
import { getAdultOnlyImageUrl } from 'src/shared/util/get-adult-only-image-url';
import { getImageUrl } from 'src/shared/util/get-image-url';
import * as request from 'supertest';
import { createTestUser } from '../helper/create-test-user';
import { createVerifiedTestUser } from '../helper/create-verified-test-user';

const identity = (name: string) => ({ name, url: name, providerId: name });
const today = () => new Date().toISOString().slice(0, 10);
const PLACEHOLDER = getAdultOnlyImageUrl();

describe('피드 공개 범위', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let redis: RedisService;
  let author: Awaited<ReturnType<typeof createVerifiedTestUser>>;
  let adult: Awaited<ReturnType<typeof createVerifiedTestUser>>;
  let minor: Awaited<ReturnType<typeof createVerifiedTestUser>>;
  let unverified: Awaited<ReturnType<typeof createTestUser>>;

  const get = async (path: string, accessToken?: string) => {
    const req = request(app.getHttpServer()).get(path);
    if (accessToken) req.set('Authorization', `Bearer ${accessToken}`);
    const { status, body } = await req.send();
    return { status, body };
  };

  const createFeed = async (data: { isPublic?: boolean; isAdult?: boolean }) =>
    await prisma.feed.create({
      data: {
        authorId: author.user.id,
        title: 'secret',
        content: 'content',
        thumbnail: 'feed/thumbnail.png',
        cards: ['feed/card.png'],
        tags: { create: { tagName: 'secrettag' } },
        ...data,
      },
    });

  const reactToFeed = async (feedId: string, userId: string) => {
    await prisma.like.create({ data: { feedId, userId } });
    await prisma.save.create({ data: { feedId, userId } });
    await prisma.feedComment.create({
      data: { feedId, writerId: userId, content: 'comment' },
    });
    await prisma.follow.create({
      data: { followerId: userId, followingId: author.user.id },
    });
  };

  const listPaths = () => ({
    latest: '/feeds/latest',
    search: '/feeds/search?keyword=secret',
    searchByTag: '/feeds/search?keyword=secrettag&sort=popular',
    monthlyRanking: `/feeds/rankings?month=${today().slice(0, 7)}`,
    dateRangeRanking: `/feeds/rankings?startDate=${today()}&endDate=${today()}`,
    authorFeeds: `/users/${author.user.id}/feeds`,
  });

  const myListPaths = {
    following: '/feeds/following',
    likes: '/me/like-feeds',
    saves: '/me/save-feeds',
  };

  beforeAll(async () => {
    const module: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = module.createNestApplication();
    prisma = module.get(PrismaService);
    redis = module.get(RedisService);
    await app.init();
  });

  beforeEach(async () => {
    author = await createVerifiedTestUser(app, identity('author'));
    adult = await createVerifiedTestUser(app, identity('adult'));
    minor = await createVerifiedTestUser(app, {
      ...identity('minor'),
      birthDate: new Date(Date.UTC(new Date().getUTCFullYear() - 15, 0, 1)),
    });
    unverified = await createTestUser(app, identity('unverified'));
  });

  afterEach(async () => {
    await prisma.user.deleteMany();
    await redis.flushall();
  });

  afterAll(async () => {
    await app.close();
  });

  describe('비공개', () => {
    it('목록 어디에도 나오지 않고 작성자의 프로필 목록에만 나온다', async () => {
      const feed = await createFeed({ isPublic: false });
      await reactToFeed(feed.id, adult.user.id);

      for (const [name, path] of Object.entries(listPaths())) {
        const { status, body } = await get(path, adult.accessToken);
        expect([name, status, body.feeds]).toEqual([name, 200, []]);
      }
      for (const [name, path] of Object.entries(myListPaths)) {
        const { status, body } = await get(path, adult.accessToken);
        expect([name, status, body.feeds]).toEqual([name, 200, []]);
      }

      const mine = await get(
        `/users/${author.user.id}/feeds`,
        author.accessToken,
      );
      expect(mine.body.feeds).toEqual([
        expect.objectContaining({ id: feed.id, isPublic: false }),
      ]);
      expect(
        (await get('/feeds/latest', author.accessToken)).body.feeds,
      ).toEqual([]);
    });

    it('비공개로 바꾸면 캐시된 랭킹과 인기 태그에서도 바로 빠진다', async () => {
      const feed = await createFeed({});
      const ranking = listPaths().monthlyRanking;
      expect((await get(ranking)).body.feeds).toHaveLength(1);
      expect((await get('/tags/popular')).body).toHaveLength(1);

      await request(app.getHttpServer())
        .put(`/feeds/${feed.id}`)
        .set('Authorization', `Bearer ${author.accessToken}`)
        .send({
          title: 'secret',
          content: 'content',
          cards: ['feed/card.png'],
          tags: ['secrettag'],
          thumbnail: 'feed/thumbnail.png',
          isPublic: false,
        })
        .expect(204);

      expect((await get(ranking)).body.feeds).toEqual([]);
      expect((await get('/tags/popular')).body).toEqual([]);
    });

    it('상세는 작성자만 보고 다른 사람에게는 없는 피드로 응답한다', async () => {
      const feed = await createFeed({ isPublic: false });

      const mine = await get(`/feeds/${feed.id}`, author.accessToken);
      expect(mine.status).toBe(200);
      expect(mine.body.isPublic).toBe(false);
      expect((await get(`/feeds/${feed.id}`, adult.accessToken)).status).toBe(
        404,
      );
      expect((await get(`/feeds/${feed.id}`)).status).toBe(404);
    });

    it('메타데이터는 내용을 담지 않는다', async () => {
      const feed = await createFeed({ isPublic: false });

      const { status, body } = await get(`/feeds/${feed.id}/meta`);

      expect(status).toBe(200);
      expect(body).toMatchObject({
        isPublic: false,
        title: '비공개 그림',
        content: '',
        tags: [],
        thumbnail: PLACEHOLDER,
      });
    });

    it('다른 사람은 댓글·좋아요 목록을 볼 수 없고 반응할 수 없다', async () => {
      const feed = await createFeed({ isPublic: false });
      await reactToFeed(feed.id, adult.user.id);

      expect(
        (await get(`/feed-comments?feedId=${feed.id}`, adult.accessToken)).body,
      ).toEqual([]);
      expect(
        (await get(`/feeds/${feed.id}/like`, adult.accessToken)).body,
      ).toEqual([]);
      expect(
        (await get(`/feed-comments?feedId=${feed.id}`, author.accessToken))
          .body,
      ).toHaveLength(1);

      const auth = `Bearer ${unverified.accessToken}`;
      const server = app.getHttpServer();
      await request(server)
        .put(`/feeds/${feed.id}/like`)
        .set('Authorization', auth)
        .expect(404);
      await request(server)
        .put(`/feeds/${feed.id}/save`)
        .set('Authorization', auth)
        .expect(404);
      await request(server)
        .post('/feed-comments')
        .set('Authorization', auth)
        .send({ feedId: feed.id, content: 'hi' })
        .expect(404);
    });

    it('프로필과 앨범의 그림 수는 작성자에게만 비공개를 포함한다', async () => {
      const album = await prisma.album.create({
        data: { userId: author.user.id, name: 'album', order: 1 },
      });
      const feed = await createFeed({ isPublic: false });
      await prisma.feed.update({
        where: { id: feed.id },
        data: { albumId: album.id },
      });

      const mine = await get(`/users/${author.user.id}`, author.accessToken);
      const others = await get(`/users/${author.user.id}`, adult.accessToken);

      expect([mine.body.feedCount, mine.body.albums[0].feedCount]).toEqual([
        1, 1,
      ]);
      expect([others.body.feedCount, others.body.albums[0].feedCount]).toEqual([
        0, 0,
      ]);
    });
  });

  describe('19금', () => {
    it('성인 인증한 유저와 작성자는 목록에서 원본을 본다', async () => {
      const feed = await createFeed({ isAdult: true });
      await reactToFeed(feed.id, adult.user.id);

      for (const [name, path] of Object.entries({
        ...listPaths(),
        ...myListPaths,
      })) {
        const { body } = await get(path, adult.accessToken);
        expect([name, body.feeds]).toEqual([
          name,
          [
            expect.objectContaining({
              isAdult: true,
              isRestricted: false,
              thumbnail: getImageUrl('feed/thumbnail.png'),
            }),
          ],
        ]);
      }

      const mine = await get('/feeds/latest', author.accessToken);
      expect(mine.body.feeds[0].isRestricted).toBe(false);
    });

    it('비로그인·미인증·미성년 유저의 목록에는 원본 이미지가 내려가지 않는다', async () => {
      const feed = await createFeed({ isAdult: true });
      await reactToFeed(feed.id, minor.user.id);
      await reactToFeed(feed.id, unverified.user.id);

      for (const token of [
        undefined,
        unverified.accessToken,
        minor.accessToken,
      ]) {
        const paths = { ...listPaths(), ...(token ? myListPaths : {}) };
        for (const [name, path] of Object.entries(paths)) {
          const { body } = await get(path, token);
          expect([name, body.feeds]).toEqual([
            name,
            [
              expect.objectContaining({
                title: 'secret',
                isAdult: true,
                isRestricted: true,
                thumbnail: PLACEHOLDER,
              }),
            ],
          ]);
          const raw = JSON.stringify(body);
          expect(raw).not.toContain('card.png');
          expect(raw).not.toContain('thumbnail.png');
          expect(raw).not.toContain('secrettag');
          expect(raw).not.toContain('"comment":{');
        }
      }
    });

    it('상세와 메타데이터도 인증 전에는 가려진다', async () => {
      const feed = await createFeed({ isAdult: true });

      const restricted = await get(`/feeds/${feed.id}`, minor.accessToken);
      expect(restricted.body).toMatchObject({
        isRestricted: true,
        thumbnail: PLACEHOLDER,
        cards: [PLACEHOLDER],
        content: '',
        tags: [],
      });

      const allowed = await get(`/feeds/${feed.id}`, adult.accessToken);
      expect(allowed.body).toMatchObject({
        isRestricted: false,
        cards: [getImageUrl('feed/card.png')],
        content: 'content',
      });

      const meta = await get(`/feeds/${feed.id}/meta`, adult.accessToken);
      expect(meta.body).toMatchObject({
        title: 'secret',
        isAdult: true,
        thumbnail: PLACEHOLDER,
        content: '',
        tags: [],
      });
    });

    it('인증 전에는 반응할 수 없고 댓글을 볼 수 없다', async () => {
      const feed = await createFeed({ isAdult: true });
      await reactToFeed(feed.id, adult.user.id);
      const auth = `Bearer ${unverified.accessToken}`;
      const server = app.getHttpServer();
      const required = {
        status: 403,
        errorCode: 'ADULT_VERIFICATION_REQUIRED',
      };

      await request(server)
        .put(`/feeds/${feed.id}/like`)
        .set('Authorization', auth)
        .expect(403, required);
      await request(server)
        .put(`/feeds/${feed.id}/save`)
        .set('Authorization', auth)
        .expect(403, required);
      await request(server)
        .post('/feed-comments')
        .set('Authorization', auth)
        .send({ feedId: feed.id, content: 'hi' })
        .expect(403, required);
      expect((await get(`/feed-comments?feedId=${feed.id}`)).body).toEqual([]);
    });

    it('인기 태그와 추천 작가 썸네일에는 쓰이지 않는다', async () => {
      await createFeed({ isAdult: true });
      await createFeed({ isPublic: false });

      expect((await get('/tags/popular')).body).toEqual([]);
      const { status, body } = await get('/users/popular', adult.accessToken);
      expect(status).toBe(200);
      expect(body.length).toBeGreaterThan(0);
      expect(
        body.flatMap((user: { thumbnails: string[] }) => user.thumbnails),
      ).toEqual([]);
    });
  });

  it('내 정보의 isAdult는 인증한 생년월일로 정해진다', async () => {
    for (const [user, isVerified, isAdult] of [
      [adult, true, true],
      [minor, true, false],
      [unverified, false, false],
    ] as const) {
      const { body } = await get('/me', user.accessToken);
      expect(body).toMatchObject({ isVerified, isAdult });
    }
  });

  describe('등록·수정', () => {
    const payload = {
      title: 'title',
      content: 'content',
      cards: ['feed/card.png'],
      tags: [],
      thumbnail: 'feed/thumbnail.png',
    };
    const create = (accessToken: string, extra: object) =>
      request(app.getHttpServer())
        .post('/feeds')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ ...payload, ...extra });

    it('성인 인증한 유저만 19금으로 올릴 수 있다', async () => {
      await create(unverified.accessToken, { isAdult: true }).expect(403);
      await create(minor.accessToken, { isAdult: true }).expect(403);
      const { body } = await create(adult.accessToken, {
        isAdult: true,
        isPublic: false,
      }).expect(201);

      expect(
        await prisma.feed.findMany({
          select: { id: true, isAdult: true, isPublic: true },
        }),
      ).toEqual([{ id: body.id, isAdult: true, isPublic: false }]);
    });

    it('성인 인증하지 않은 유저는 기존 그림을 19금으로 바꿀 수 없다', async () => {
      const { body } = await create(unverified.accessToken, {}).expect(201);

      await request(app.getHttpServer())
        .put(`/feeds/${body.id}`)
        .set('Authorization', `Bearer ${unverified.accessToken}`)
        .send({ ...payload, isAdult: true })
        .expect(403);
    });

    it.each([{ isPublic: 'false' }, { isAdult: 'false' }])(
      'boolean이 아닌 값 %j 은 거부하고 기존 값을 유지한다',
      async (extra) => {
        const feed = await createFeed({ isPublic: false });

        await create(author.accessToken, extra).expect(400);
        await request(app.getHttpServer())
          .put(`/feeds/${feed.id}`)
          .set('Authorization', `Bearer ${author.accessToken}`)
          .send({ ...payload, ...extra })
          .expect(400);

        expect(
          await prisma.feed.findUniqueOrThrow({ where: { id: feed.id } }),
        ).toMatchObject({ isPublic: false, isAdult: false });
      },
    );

    it.each([
      ['값을 보내지 않으면', {}],
      ['null을 보내면(앱 1.2.5)', { isPublic: null, isAdult: null }],
    ])(
      '%s 생성은 공개·전체이용가, 수정은 기존 값을 유지한다',
      async (_, omitted) => {
        const { body } = await create(adult.accessToken, omitted).expect(201);
        const find = () =>
          prisma.feed.findUniqueOrThrow({ where: { id: body.id } });
        expect(await find()).toMatchObject({ isPublic: true, isAdult: false });

        const update = (extra: object) =>
          request(app.getHttpServer())
            .put(`/feeds/${body.id}`)
            .set('Authorization', `Bearer ${adult.accessToken}`)
            .send({ ...payload, ...extra })
            .expect(204);
        await update({ isPublic: false, isAdult: true });
        await update(omitted);

        expect(await find()).toMatchObject({ isPublic: false, isAdult: true });
      },
    );
  });
});
