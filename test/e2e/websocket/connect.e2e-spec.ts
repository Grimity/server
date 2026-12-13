import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { AppModule } from 'src/app.module';
import { Socket as ClientSocket, io } from 'socket.io-client';
import { PrismaService } from 'src/database/prisma/prisma.service';
import { RedisService } from 'src/database/redis/redis.service';
import { createTestUser } from '../helper/create-test-user';
import * as request from 'supertest';
import { AuthService } from 'src/module/auth/auth.service';
import {
  WEB_ACCESS_COOKIE,
  WEB_REFRESH_COOKIE,
} from 'src/common/config/auth.config';

const WWW = 'https://www.grimity.com';
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36';

describe('GlobalGateway connect', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let redisService: RedisService;

  beforeAll(async () => {
    const module: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = module.createNestApplication();

    await app.init();
    await app.listen(3000);

    prisma = app.get<PrismaService>(PrismaService);
    redisService = app.get<RedisService>(RedisService);
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(async () => {
    // 각 테스트 후 클라이언트 소켓 닫기
    await redisService.flushall();
    await prisma.user.deleteMany();
  });

  it('accessToken이 없을 때 401응답을 보낸다', async () => {
    await new Promise((resolve, reject) => {
      const clientSocket = io('http://localhost:3000');

      clientSocket.on('error', (err) => {
        expect(err.statusCode).toBe(401);
        clientSocket.close();
        resolve(true);
      });
    });
  });

  it('accessToken이 유효하지 않을 때 401 응답을 반환한다', async () => {
    await new Promise((resolve) => {
      const clientSocket = io('http://localhost:3000', {
        auth: {
          accessToken: 'invalid',
        },
      });

      clientSocket.on('error', (err) => {
        expect(err.statusCode).toBe(401);
        clientSocket.close();
        resolve(true);
      });
    });
  });

  it('connection 성공 시 redis에 subscribe를 한다', async () => {
    // given
    const { accessToken, user } = await createTestUser(app, { name: 'test' });

    // when
    const clientSocket = await new Promise<ClientSocket>((resolve) => {
      const clientSocket = io('http://localhost:3000', {
        auth: {
          accessToken,
        },
      });

      clientSocket.on('connect', async () => {
        resolve(clientSocket);
      });
    });

    // then
    const isOnline = await redisService.isSubscribed(`user:${user.id}`);
    expect(isOnline).toBe(true);

    // cleanup
    clientSocket.close();
  });

  describe('로그인 쿠키로 연결', () => {
    /** 웹 로그인으로 쿠키 두 개를 받는다. */
    async function loginCookies(name = 'test') {
      const { user, accessToken } = await createTestUser(app, {
        name,
        url: name,
        providerId: name,
        email: `${name}@example.com`,
      });
      const spy = jest
        .spyOn(app.get(AuthService), 'getKakaoProfile')
        .mockResolvedValue({ kakaoId: name, email: `${name}@example.com` });
      try {
        const response = await request(app.getHttpServer())
          .post('/auth/login')
          .set('Origin', WWW)
          .set('User-Agent', UA)
          .send({ provider: 'kakao', providerAccessToken: 'mock' })
          .expect(200);
        const values = (
          response.headers['set-cookie'] as unknown as string[]
        ).map((value) => value.split(';')[0]);
        return {
          user,
          accessToken,
          access: values.find((value) =>
            value.startsWith(`${WEB_ACCESS_COOKIE}=`),
          )!,
          refresh: values.find((value) =>
            value.startsWith(`${WEB_REFRESH_COOKIE}=`),
          )!,
        };
      } finally {
        spy.mockRestore();
      }
    }

    /** 연결 결과: 연결됐으면 'connected', 거절됐으면 서버가 보낸 statusCode. */
    function connect(options: {
      cookie?: string;
      origin?: string;
      accessToken?: string;
      transports?: string[];
    }) {
      return new Promise<{ status: 'connected' | number }>((resolve) => {
        const extraHeaders: Record<string, string> = { 'User-Agent': UA };
        if (options.cookie) extraHeaders.Cookie = options.cookie;
        if (options.origin) extraHeaders.Origin = options.origin;
        const clientSocket = io('http://localhost:3000', {
          transports: options.transports ?? ['websocket'],
          extraHeaders,
          auth: options.accessToken
            ? { accessToken: options.accessToken }
            : undefined,
          reconnection: false,
        });
        // 서버가 방에 넣고 구독까지 끝낸 뒤 보내는 이벤트
        clientSocket.on('connected', () => {
          clientSocket.close();
          resolve({ status: 'connected' });
        });
        clientSocket.on('error', (err) => {
          clientSocket.close();
          resolve({ status: err.statusCode });
        });
      });
    }

    it('access 쿠키만으로 연결하고 세션 행을 보지 않는다', async () => {
      const { user, access, refresh } = await loginCookies();
      expect(
        await connect({ cookie: `${refresh}; ${access}`, origin: WWW }),
      ).toEqual({ status: 'connected' });

      await prisma.refreshToken.deleteMany();
      const clientSocket = await new Promise<ClientSocket>((resolve) => {
        const socket = io('http://localhost:3000', {
          transports: ['websocket'],
          extraHeaders: { 'User-Agent': UA, Cookie: access, Origin: WWW },
          reconnection: false,
        });
        socket.on('connected', () => resolve(socket));
      });
      expect(await redisService.isSubscribed(`user:${user.id}`)).toBe(true);
      clientSocket.close();
    });

    it('access 쿠키가 없거나 만료·위조면 refresh 쿠키로 세션을 확인한다', async () => {
      const { access, refresh } = await loginCookies();
      for (const cookie of [
        refresh,
        `${refresh}; ${access}tampered`,
        `${refresh}; ${WEB_ACCESS_COOKIE}=invalid`,
      ]) {
        expect(await connect({ cookie, origin: WWW })).toEqual({
          status: 'connected',
        });
      }
      // 세션이 폐기되면 refresh 쿠키로는 연결할 수 없다.
      await prisma.refreshToken.deleteMany();
      expect(await connect({ cookie: refresh, origin: WWW })).toEqual({
        status: 401,
      });
    });

    it('쿠키가 위조됐거나 없으면 401이다', async () => {
      await loginCookies();
      for (const cookie of [
        undefined,
        `${WEB_ACCESS_COOKIE}=invalid`,
        `${WEB_REFRESH_COOKIE}=invalid`,
        `${WEB_REFRESH_COOKIE}=invalid; ${WEB_ACCESS_COOKIE}=invalid`,
      ]) {
        expect(await connect({ cookie, origin: WWW })).toEqual({
          status: 401,
        });
      }
    });

    it('허용하지 않은 Origin이나 Origin 없는 쿠키 연결은 403이다', async () => {
      const { access, refresh } = await loginCookies();
      for (const origin of [
        undefined,
        'https://evil.example',
        'https://www.grimity.com.evil.example',
      ]) {
        for (const cookie of [access, refresh, `${refresh}; ${access}`]) {
          expect(await connect({ cookie, origin })).toEqual({ status: 403 });
        }
      }
    });

    it('accessToken을 보내면 쿠키를 보지 않고 토큰의 계정으로 연결한다', async () => {
      const cookieUser = await loginCookies('cookie-user');
      const tokenUser = await createTestUser(app, {
        name: 'token-user',
        url: 'token-user',
        providerId: 'token-user',
        email: 'token-user@example.com',
      });
      const clientSocket = await new Promise<ClientSocket>((resolve) => {
        const socket = io('http://localhost:3000', {
          transports: ['websocket'],
          // Origin이 없어도 토큰 인증은 기존처럼 통과한다(앱).
          extraHeaders: {
            'User-Agent': UA,
            Cookie: `${cookieUser.refresh}; ${cookieUser.access}`,
          },
          auth: { accessToken: tokenUser.accessToken },
          reconnection: false,
        });
        socket.on('connected', () => resolve(socket));
      });
      expect(await redisService.isSubscribed(`user:${tokenUser.user.id}`)).toBe(
        true,
      );
      expect(
        await redisService.isSubscribed(`user:${cookieUser.user.id}`),
      ).toBe(false);
      clientSocket.close();
      // 잘못된 토큰은 유효한 쿠키가 있어도 401이다.
      expect(
        await connect({
          cookie: `${cookieUser.refresh}; ${cookieUser.access}`,
          origin: WWW,
          accessToken: 'invalid',
        }),
      ).toEqual({ status: 401 });
    });

    it('HTTP long-polling으로도 쿠키로 연결하고, 허용한 Origin에만 credentials CORS를 돌려준다', async () => {
      const { access, refresh } = await loginCookies();
      expect(
        await connect({
          cookie: `${refresh}; ${access}`,
          origin: WWW,
          transports: ['polling'],
        }),
      ).toEqual({ status: 'connected' });

      const polling = (origin: string) =>
        request(app.getHttpServer())
          .get('/socket.io/')
          .query({ EIO: 4, transport: 'polling' })
          .set('Origin', origin);
      const trusted = await polling(WWW).expect(200);
      expect(trusted.headers['access-control-allow-origin']).toBe(WWW);
      expect(trusted.headers['access-control-allow-credentials']).toBe('true');
      const untrusted = await polling('https://evil.example').expect(200);
      expect(untrusted.headers['access-control-allow-origin']).toBe('*');
      expect(
        untrusted.headers['access-control-allow-credentials'],
      ).toBeUndefined();
    });
  });
});
