import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { createHmac } from 'crypto';
import * as request from 'supertest';
import { AppModule } from 'src/app.module';
import {
  createCorsOptions,
  WEB_ACCESS_COOKIE,
  WEB_REFRESH_COOKIE,
} from 'src/common/config/auth.config';
import { PrismaService } from 'src/database/prisma/prisma.service';
import { AuthService } from 'src/module/auth/auth.service';
import { PushService } from 'src/module/push/push.service';

const WWW = 'https://www.grimity.com';
const BOARD = 'https://board.grimity.com';
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36';

describe('Shared web session (legacy header auth compatibility)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let jwt: JwtService;
  let config: ConfigService;
  let auth: AuthService;
  let userId: string;

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PushService)
      .useValue({ pushNotification: jest.fn() })
      .compile();
    app = module.createNestApplication();
    prisma = module.get(PrismaService);
    jwt = module.get(JwtService);
    config = module.get(ConfigService);
    auth = module.get(AuthService);
    app.enableCors(createCorsOptions(config));
    jest.spyOn(auth, 'getKakaoProfile').mockResolvedValue({
      kakaoId: 'web-session-test',
      email: 'web-session@test.com',
    });
    await app.init();
  });

  beforeEach(async () => {
    const user = await prisma.user.create({
      data: {
        provider: 'KAKAO',
        providerId: 'web-session-test',
        name: 'web-session-test',
        url: 'web-session-test',
        email: 'web-session@test.com',
      },
    });
    userId = user.id;
  });

  afterEach(async () => {
    await prisma.user.deleteMany();
  });

  afterAll(async () => {
    await app.close();
  });

  function login(origin?: string, cookie?: string) {
    const call = request(app.getHttpServer())
      .post('/auth/login')
      .set('User-Agent', UA);
    if (origin) call.set('Origin', origin);
    if (cookie) call.set('Cookie', cookie);
    return call.send({
      provider: 'kakao',
      providerAccessToken: 'mock-provider-token',
    });
  }

  function cookieOf(response: request.Response): string {
    return (response.headers['set-cookie'] as unknown as string[])[0].split(
      ';',
    )[0];
  }

  /** 응답이 심은 두 쿠키. session은 grimity_refresh(refreshToken 역할), access는 grimity_access(accessToken 역할)다. */
  function cookiesOf(response: request.Response) {
    const values = (
      (response.headers['set-cookie'] as unknown as string[]) ?? []
    ).map((value) => value.split(';')[0]);
    return {
      session: values.find((value) =>
        value.startsWith(`${WEB_REFRESH_COOKIE}=`),
      )!,
      access: values.find((value) =>
        value.startsWith(`${WEB_ACCESS_COOKIE}=`),
      )!,
    };
  }

  function valueOf(cookie: string): string {
    return decodeURIComponent(cookie.slice(cookie.indexOf('=') + 1));
  }

  function accessSecret(): string {
    return createHmac('sha256', config.getOrThrow<string>('JWT_SECRET'))
      .update('grimity:web-access:v1')
      .digest('hex');
  }

  function me(cookie?: string, origin: string | undefined = BOARD) {
    const call = request(app.getHttpServer()).get('/me').set('User-Agent', UA);
    if (origin) call.set('Origin', origin);
    if (cookie) call.set('Cookie', cookie);
    return call;
  }

  function cookieLogout(cookie?: string, origin = BOARD) {
    const call = request(app.getHttpServer())
      .post('/auth/logout')
      .set('User-Agent', UA)
      .set('Origin', origin);
    if (cookie) call.set('Cookie', cookie);
    return call;
  }

  function expectCleared(response: request.Response) {
    const cleared = response.headers['set-cookie'] as unknown as string[];
    expect(cleared).toHaveLength(2);
    for (const name of [WEB_REFRESH_COOKIE, WEB_ACCESS_COOKIE]) {
      const cookie = cleared.find((value) => value.startsWith(`${name}=;`));
      expect(cookie).toContain('Expires=Thu, 01 Jan 1970');
      expect(cookie).toContain('Path=/;');
    }
  }

  function sessionRows() {
    return prisma.refreshToken.findMany({
      where: { token: { startsWith: 'web-session:' } },
    });
  }

  function restore(cookie?: string, origin = BOARD) {
    const call = request(app.getHttpServer())
      .get('/auth/refresh')
      .set('User-Agent', UA)
      .set('Origin', origin);
    if (cookie) call.set('Cookie', cookie);
    return call;
  }

  function refresh(token: string, cookie?: string, origin?: string) {
    const call = request(app.getHttpServer())
      .get('/auth/refresh')
      .set('User-Agent', UA)
      .set('Authorization', `Bearer ${token}`);
    if (cookie) call.set('Cookie', cookie);
    if (origin) call.set('Origin', origin);
    return call;
  }

  it('keeps existing browsers working through repeated refreshes without sending cookies', async () => {
    const loggedIn = await login(WWW).expect(200);
    const first = await refresh(
      loggedIn.body.refreshToken,
      undefined,
      WWW,
    ).expect(200);
    const second = await refresh(
      first.body.refreshToken,
      undefined,
      WWW,
    ).expect(200);
    const me = await request(app.getHttpServer())
      .get('/me')
      .set('Authorization', `Bearer ${second.body.accessToken}`)
      .expect(200);
    expect(me.body.id).toBe(userId);
    await request(app.getHttpServer())
      .post('/auth/logout')
      .set('Origin', WWW)
      .set('User-Agent', UA)
      .set('Authorization', `Bearer ${second.body.refreshToken}`)
      .expect(204);
  });

  it('authenticates existing read and write APIs with only the shared cookie', async () => {
    const loggedIn = await login(WWW).expect(200);
    const cookie = cookieOf(loggedIn);
    const me = await request(app.getHttpServer())
      .get('/me')
      .set('Origin', BOARD)
      .set('User-Agent', UA)
      .set('Cookie', cookie)
      .expect(200);
    expect(me.body.id).toBe(userId);
    expect(me.headers['cache-control']).toContain('no-store');
    expect(me.headers.vary).toContain('Cookie');
    await request(app.getHttpServer())
      .put('/me')
      .set('Origin', BOARD)
      .set('User-Agent', UA)
      .set('Cookie', cookie)
      .send({
        name: 'updated-user',
        url: 'updated_user',
        description: 'updated via cookie',
        links: [],
      })
      .expect(204);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: userId } }))
        .description,
    ).toBe('updated via cookie');
  });

  it('does not fall back to a valid cookie on missing Bearer values, malformed, expired or revoked headers', async () => {
    const loggedIn = await login(WWW).expect(200);
    const cookie = cookieOf(loggedIn);
    const expiredAccess = jwt.sign({ id: userId }, { expiresIn: -1 });
    const expiredRefresh = jwt.sign(
      { id: userId, type: 'WEB', device: 'desktop', model: 'macOS Chrome' },
      {
        secret: config.get('JWT_REFRESH_SECRET'),
        expiresIn: -1,
      },
    );
    for (const header of [
      '',
      'Bearer',
      'Basic bad',
      'Bearer broken',
      `Bearer ${expiredAccess}`,
    ]) {
      const rejected = await request(app.getHttpServer())
        .get('/me')
        .set('Origin', WWW)
        .set('User-Agent', UA)
        .set('Cookie', cookie)
        .set('Authorization', header)
        .expect(401);
      expect(rejected.headers['set-cookie']).toBeUndefined();
    }
    const rotated = await refresh(
      loggedIn.body.refreshToken,
      cookie,
      WWW,
    ).expect(200);
    for (const [method, path] of [
      ['get', '/auth/refresh'],
      ['post', '/auth/logout'],
    ] as const) {
      for (const header of [
        '',
        'Bearer',
        'Basic bad',
        'Bearer broken',
        `Bearer ${expiredRefresh}`,
        `Bearer ${loggedIn.body.refreshToken}`,
      ]) {
        const rejected = await request(app.getHttpServer())
          [method](path)
          .set('Origin', WWW)
          .set('User-Agent', UA)
          .set('Cookie', cookie)
          .set('Authorization', header)
          .expect(401);
        expect(rejected.headers['set-cookie']).toBeUndefined();
      }
    }
    await restore(cookie).expect(200);
    await refresh(rotated.body.refreshToken).expect(200);
  });

  it('keeps optional-auth behavior and never falls back from an invalid header to a cookie', async () => {
    const loggedIn = await login(WWW).expect(200);
    const target = await prisma.user.create({
      data: {
        provider: 'KAKAO',
        providerId: 'target',
        name: 'target',
        url: 'target',
        email: 'target@test.com',
      },
    });
    await prisma.follow.create({
      data: { followerId: userId, followingId: target.id },
    });
    const profile = (header?: string, cookie?: string) => {
      const call = request(app.getHttpServer())
        .get(`/users/${target.id}`)
        .set('Origin', BOARD)
        .set('User-Agent', UA);
      if (header !== undefined) call.set('Authorization', header);
      if (cookie) call.set('Cookie', cookie);
      return call;
    };
    expect(
      (await profile(undefined, cookieOf(loggedIn)).expect(200)).body
        .isFollowing,
    ).toBe(true);
    const otherAccountHeader = jwt.sign({ id: target.id });
    expect(
      (
        await profile(
          `Bearer ${otherAccountHeader}`,
          cookieOf(loggedIn),
        ).expect(200)
      ).body.isFollowing,
    ).toBe(false);
    for (const header of [
      '',
      'Basic bad',
      'Bearer invalid',
      `Bearer ${jwt.sign({ id: userId }, { expiresIn: -1 })}`,
    ]) {
      expect(
        (await profile(header, cookieOf(loggedIn)).expect(200)).body
          .isFollowing,
      ).toBe(false);
    }
    expect((await profile().expect(200)).body.isFollowing).toBe(false);
    expect(
      (await profile(undefined, `${WEB_REFRESH_COOKIE}=invalid`).expect(200))
        .body.isFollowing,
    ).toBe(false);
  });

  it('removes the separate session endpoints', async () => {
    await request(app.getHttpServer()).post('/auth/session').expect(404);
    await request(app.getHttpServer()).delete('/auth/session').expect(404);
  });

  it('preserves header-only login and refresh JSON without issuing a cookie', async () => {
    const response = await login().expect(200);
    expect(response.body).toEqual({
      id: userId,
      accessToken: expect.any(String),
      refreshToken: expect.any(String),
    });
    expect(response.headers['set-cookie']).toBeUndefined();
    const renewed = await refresh(response.body.refreshToken).expect(200);
    expect(renewed.body).toEqual({
      accessToken: expect.any(String),
      refreshToken: expect.any(String),
    });
    expect(renewed.body.refreshToken).not.toBe(response.body.refreshToken);
    expect(await prisma.refreshToken.count()).toBe(1);
  });

  it('keeps native app login, refresh and logout header-based', async () => {
    const response = await request(app.getHttpServer())
      .post('/auth/login')
      .set('grimity-app-device', 'mobile')
      .set('grimity-app-model', 'iPhone 12')
      .send({
        provider: 'kakao',
        providerAccessToken: 'mock',
        deviceId: 'native-device',
      })
      .expect(200);
    expect(response.headers['set-cookie']).toBeUndefined();
    const renewed = await request(app.getHttpServer())
      .get('/auth/refresh')
      .set('grimity-app-device', 'mobile')
      .set('grimity-app-model', 'iPhone 12')
      .set('Authorization', `Bearer ${response.body.refreshToken}`)
      .expect(200);
    expect(renewed.headers['set-cookie']).toBeUndefined();
    expect((await prisma.refreshToken.findFirst())?.deviceId).toBe(
      'native-device',
    );
    await request(app.getHttpServer())
      .post('/auth/logout')
      .set('grimity-app-device', 'mobile')
      .set('grimity-app-model', 'iPhone 12')
      .set('Authorization', `Bearer ${renewed.body.refreshToken}`)
      .expect(204);
    expect(await prisma.refreshToken.count()).toBe(0);
  });

  it('adds an HttpOnly host-only cookie while preserving the login body', async () => {
    const response = await login(WWW).expect(200);
    expect(response.body).toEqual({
      id: userId,
      accessToken: expect.any(String),
      refreshToken: expect.any(String),
    });
    const cookie = response.headers['set-cookie'][0];
    expect(cookie).toContain(`${WEB_REFRESH_COOKIE}=`);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/;');
    expect(cookie).not.toContain('Domain=');
    expect(cookieOf(response)).not.toContain(response.body.refreshToken);
    expect(response.headers['cache-control']).toContain('no-store');
    const restored = await restore(cookieOf(response)).expect(200);
    expect(jwt.decode<{ id: string }>(restored.body.accessToken).id).toBe(
      userId,
    );
    expect(restored.body.refreshToken).not.toBe(response.body.refreshToken);
    await request(app.getHttpServer())
      .get('/me')
      .set('Authorization', `Bearer ${restored.body.accessToken}`)
      .expect(200);
  });

  it('issues a cookie on browser registration without changing the response contract', async () => {
    await prisma.user.deleteMany();
    const response = await request(app.getHttpServer())
      .post('/auth/register')
      .set('Origin', WWW)
      .set('User-Agent', UA)
      .send({
        provider: 'kakao',
        providerAccessToken: 'mock',
        name: 'new-user',
        url: 'new_user',
      })
      .expect(201);
    expect(response.body).toEqual({
      id: expect.any(String),
      accessToken: expect.any(String),
      refreshToken: expect.any(String),
    });
    await restore(cookieOf(response)).expect(200);
  });

  it('upgrades a pre-existing refresh token without a sessionId during refresh', async () => {
    const oldToken = jwt.sign(
      { id: userId, type: 'WEB', device: 'desktop', model: 'macOS Chrome' },
      {
        secret: config.get('JWT_REFRESH_SECRET'),
        expiresIn: config.get('JWT_REFRESH_EXPIRES_IN'),
      },
    );
    await prisma.refreshToken.create({
      data: {
        userId,
        token: oldToken,
        type: 'WEB',
        device: 'desktop',
        model: 'macOS Chrome',
        ip: '127.0.0.1',
      },
    });
    const upgraded = await refresh(oldToken, undefined, WWW).expect(200);
    expect(upgraded.body).toEqual({
      accessToken: expect.any(String),
      refreshToken: expect.any(String),
    });
    const restored = await restore(cookieOf(upgraded)).expect(200);
    expect(jwt.decode<{ id: string }>(restored.body.accessToken).id).toBe(
      userId,
    );
    await refresh(oldToken).expect(401);
  });

  it('handles concurrent cookie restores and independent website refreshes', async () => {
    const www = await login(WWW).expect(200);
    const cookie = cookieOf(www);
    const responses = await Promise.all(
      Array.from({ length: 4 }, () => restore(cookie)),
    );
    expect(responses.map((response) => response.status)).toEqual([
      200, 200, 200, 200,
    ]);
    expect(
      new Set(responses.map((response) => response.body.refreshToken)).size,
    ).toBe(4);
    const renewed = await Promise.all([
      refresh(www.body.refreshToken, cookie, WWW),
      refresh(responses[0].body.refreshToken, cookie, BOARD),
      restore(cookie),
    ]);
    expect(renewed.map((response) => response.status)).toEqual([200, 200, 200]);
    // An earlier cookie still references the same live session after renewal.
    await restore(cookie).expect(200);
    await refresh(renewed[0].body.refreshToken).expect(200);
  });

  it('revokes both websites on header logout, without logging out other browsers', async () => {
    const www = await login(WWW).expect(200);
    const board = await restore(cookieOf(www)).expect(200);
    const otherBrowser = await login(WWW).expect(200);
    const loggedOut = await request(app.getHttpServer())
      .post('/auth/logout')
      .set('Origin', WWW)
      .set('User-Agent', UA)
      .set('Cookie', cookieOf(www))
      .set('Authorization', `Bearer ${www.body.refreshToken}`)
      .expect(204);
    expect(loggedOut.headers['set-cookie'][0]).toContain(
      'Expires=Thu, 01 Jan 1970',
    );
    await restore(cookieOf(www)).expect(401);
    await refresh(board.body.refreshToken).expect(401);
    await restore(cookieOf(otherBrowser)).expect(200);
  });

  it('supports cookie-only logout on the existing route and prevents session resurrection', async () => {
    const loggedIn = await login(WWW).expect(200);
    const cookie = cookieOf(loggedIn);
    const response = await request(app.getHttpServer())
      .post('/auth/logout')
      .set('Origin', BOARD)
      .set('User-Agent', UA)
      .set('Cookie', cookie)
      .expect(204);
    expect(response.headers['set-cookie'][0]).toContain(
      'Expires=Thu, 01 Jan 1970',
    );
    expect(response.headers['set-cookie'][0]).toContain('Path=/;');
    await refresh(loggedIn.body.refreshToken, cookie, WWW).expect(401);
    await restore(cookie).expect(401);
    await request(app.getHttpServer())
      .post('/auth/logout')
      .set('Origin', WWW)
      .expect(401);
  });

  it('uses header account A over cookie account B for reads, refresh and logout', async () => {
    const accountA = await login(WWW).expect(200);
    const second = await prisma.user.create({
      data: {
        provider: 'KAKAO',
        providerId: 'second-user',
        name: 'second-user',
        url: 'second-user',
        email: 'second@test.com',
      },
    });
    const spy = jest.spyOn(auth, 'getKakaoProfile').mockResolvedValue({
      kakaoId: 'second-user',
      email: 'second@test.com',
    });
    let accountB: request.Response;
    try {
      accountB = await login(BOARD).expect(200);
    } finally {
      spy.mockResolvedValue({
        kakaoId: 'web-session-test',
        email: 'web-session@test.com',
      });
    }
    const cookieB = cookieOf(accountB);
    const me = await request(app.getHttpServer())
      .get('/me')
      .set('Origin', WWW)
      .set('User-Agent', UA)
      .set('Cookie', cookieB)
      .set('Authorization', `Bearer ${accountA.body.accessToken}`)
      .expect(200);
    expect(me.body.id).toBe(userId);
    const renewed = await refresh(
      accountA.body.refreshToken,
      cookieB,
      WWW,
    ).expect(200);
    expect(jwt.decode<{ id: string }>(renewed.body.accessToken).id).toBe(
      userId,
    );
    const cookieA = await restore(cookieOf(renewed)).expect(200);
    expect(jwt.decode<{ id: string }>(cookieA.body.accessToken).id).toBe(
      userId,
    );
    const loggedOut = await request(app.getHttpServer())
      .post('/auth/logout')
      .set('Origin', WWW)
      .set('User-Agent', UA)
      .set('Cookie', cookieB)
      .set('Authorization', `Bearer ${renewed.body.refreshToken}`)
      .expect(204);
    expect(loggedOut.headers['set-cookie']).toBeUndefined();
    const stillB = await restore(cookieB).expect(200);
    expect(jwt.decode<{ id: string }>(stillB.body.accessToken).id).toBe(
      second.id,
    );
    await restore(cookieOf(accountA)).expect(401);
  });

  it('revokes the old shared session when explicitly logging in to another account', async () => {
    const oldAccount = await login(WWW).expect(200);
    await prisma.user.create({
      data: {
        provider: 'KAKAO',
        providerId: 'second-user',
        name: 'second-user',
        url: 'second-user',
        email: 'second@test.com',
      },
    });
    const spy = jest.spyOn(auth, 'getKakaoProfile').mockResolvedValue({
      kakaoId: 'second-user',
      email: 'second@test.com',
    });
    try {
      const newAccount = await login(BOARD, cookieOf(oldAccount)).expect(200);
      await restore(cookieOf(oldAccount)).expect(401);
      await refresh(oldAccount.body.refreshToken).expect(401);
      await restore(cookieOf(newAccount)).expect(200);
    } finally {
      spy.mockResolvedValue({
        kakaoId: 'web-session-test',
        email: 'web-session@test.com',
      });
    }
  });

  it.each([
    undefined,
    'null',
    'https://evil.example',
    'https://www.grimity.com.evil.example',
    'https://untrusted.grimity.com',
  ])(
    'rejects cookie requests from an untrusted/missing Origin: %s',
    async (origin) => {
      const loggedIn = await login(WWW).expect(200);
      for (const [method, path] of [
        ['get', '/auth/refresh'],
        ['post', '/auth/logout'],
        ['get', '/me'],
        ['put', '/me'],
      ] as const) {
        const call = request(app.getHttpServer())
          [method](path)
          .set('User-Agent', UA)
          .set('Cookie', cookieOf(loggedIn));
        if (origin) call.set('Origin', origin);
        const response = await call.expect(403);
        expect(response.headers['set-cookie']).toBeUndefined();
        expect(response.headers['cache-control']).toContain('no-store');
      }
      await restore(cookieOf(loggedIn)).expect(200);
    },
  );

  it('preserves legacy login on other origins without issuing or modifying cookies', async () => {
    const trusted = await login(WWW).expect(200);
    const response = await login(
      'http://localhost:3000',
      cookieOf(trusted),
    ).expect(200);
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.headers['access-control-allow-origin']).toBe('*');
    expect(
      response.headers['access-control-allow-credentials'],
    ).toBeUndefined();
    await restore(cookieOf(trusted)).expect(200);
    await refresh(
      response.body.refreshToken,
      cookieOf(trusted),
      'http://localhost:3000',
    ).expect(200);
  });

  it('rejects absent, malformed, tampered, duplicate and wrong-purpose cookies', async () => {
    const loggedIn = await login(WWW).expect(200);
    const cookie = cookieOf(loggedIn);
    for (const invalid of [
      undefined,
      `${WEB_REFRESH_COOKIE}=%ZZ`,
      `${cookie}tampered`,
      `${cookie}; ${cookie}`,
      `${WEB_REFRESH_COOKIE}=${loggedIn.body.refreshToken}`,
    ]) {
      await restore(invalid).expect(401);
    }
    const cookieToken = decodeURIComponent(
      cookie.slice(cookie.indexOf('=') + 1),
    );
    await refresh(cookieToken).expect(401);
    await request(app.getHttpServer())
      .get('/me')
      .set('Authorization', `Bearer ${cookieToken}`)
      .expect(401);
  });

  it('rejects expired cookies and expired DB sessions', async () => {
    const loggedIn = await login(WWW).expect(200);
    const cookie = cookieOf(loggedIn);
    const original = jwt.decode<{ id: string; sessionId: string }>(
      decodeURIComponent(cookie.split('=')[1]),
    );
    const secret = createHmac(
      'sha256',
      config.getOrThrow<string>('JWT_REFRESH_SECRET'),
    )
      .update('grimity:web-session:v1')
      .digest('hex');
    const expired = jwt.sign(
      {
        id: original.id,
        sessionId: original.sessionId,
        purpose: 'web-session',
      },
      { secret, expiresIn: -1 },
    );
    await restore(`${WEB_REFRESH_COOKIE}=${expired}`).expect(401);
    await prisma.refreshToken.updateMany({
      where: { token: { startsWith: 'web-session:' } },
      data: { updatedAt: new Date(0) },
    });
    await restore(cookie).expect(401);
    await refresh(loggedIn.body.refreshToken).expect(401);
  });

  it('does not accept a session from another client type or browser model', async () => {
    const loggedIn = await login(WWW).expect(200);
    await request(app.getHttpServer())
      .get('/auth/refresh')
      .set('Origin', BOARD)
      .set('grimity-app-device', 'mobile')
      .set('grimity-app-model', 'iPhone 12')
      .set('Cookie', cookieOf(loggedIn))
      .expect(403);
    await request(app.getHttpServer())
      .get('/auth/refresh')
      .set('Origin', BOARD)
      .set(
        'User-Agent',
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
      )
      .set('Cookie', cookieOf(loggedIn))
      .expect(401);
  });

  it('returns explicit credentialed CORS headers for both websites', async () => {
    for (const origin of [WWW, BOARD]) {
      const preflight = await request(app.getHttpServer())
        .options('/auth/refresh')
        .set('Origin', origin)
        .set('Access-Control-Request-Method', 'POST')
        .set('Access-Control-Request-Headers', 'content-type,authorization')
        .expect(204);
      expect(preflight.headers['access-control-allow-origin']).toBe(origin);
      expect(preflight.headers['access-control-allow-credentials']).toBe(
        'true',
      );
      expect(preflight.headers.vary).toContain('Origin');
      const response = await login(origin).expect(200);
      expect(response.headers['access-control-allow-origin']).toBe(origin);
    }
    const rejected = await request(app.getHttpServer())
      .options('/auth/refresh')
      .set('Origin', 'https://evil.example')
      .set('Access-Control-Request-Method', 'POST');
    expect(rejected.headers['access-control-allow-origin']).toBe('*');
    expect(
      rejected.headers['access-control-allow-credentials'],
    ).toBeUndefined();
    expect(rejected.headers.vary).toContain('Origin');
  });

  describe('access cookie (accessToken) + session cookie (refreshToken)', () => {
    it('issues both cookies with the lifetimes of JWT_EXPIRES_IN and JWT_REFRESH_EXPIRES_IN', async () => {
      const response = await login(WWW).expect(200);
      const raw = response.headers['set-cookie'] as unknown as string[];
      expect(raw).toHaveLength(2);
      const rawAccess = raw.find((value) =>
        value.startsWith(`${WEB_ACCESS_COOKIE}=`),
      )!;
      expect(rawAccess).toContain('HttpOnly');
      expect(rawAccess).toContain('Secure');
      expect(rawAccess).toContain('SameSite=Lax');
      expect(rawAccess).toContain('Path=/;');
      expect(rawAccess).not.toContain('Domain=');

      const lifetime = (name: string) => {
        const probe = jwt.decode<{ exp: number; iat: number }>(
          jwt.sign({}, { secret: 'probe', expiresIn: config.get(name) }),
        );
        return probe.exp - probe.iat;
      };
      const { access, session } = cookiesOf(response);
      const accessPayload = jwt.decode<{
        id: string;
        sessionId: string;
        exp: number;
        iat: number;
      }>(valueOf(access));
      const sessionPayload = jwt.decode<{
        sessionId: string;
        exp: number;
        iat: number;
      }>(valueOf(session));
      expect(accessPayload.id).toBe(userId);
      expect(accessPayload.sessionId).toBe(sessionPayload.sessionId);
      expect(sessionPayload.exp - sessionPayload.iat).toBe(
        lifetime('JWT_REFRESH_EXPIRES_IN'),
      );
      expect(accessPayload.exp - accessPayload.iat).toBe(
        Math.min(
          lifetime('JWT_EXPIRES_IN'),
          lifetime('JWT_REFRESH_EXPIRES_IN'),
        ),
      );
    });

    it('authenticates with the access cookie alone, without reading or touching the session row', async () => {
      const loggedIn = await login(WWW).expect(200);
      const { access, session } = cookiesOf(loggedIn);
      const stale = new Date(Date.now() - 60 * 60 * 1000);
      await prisma.refreshToken.updateMany({
        where: { token: { startsWith: 'web-session:' } },
        data: { updatedAt: stale },
      });

      const withBoth = await me(`${session}; ${access}`).expect(200);
      expect(withBoth.body.id).toBe(userId);
      expect(withBoth.headers['set-cookie']).toBeUndefined();
      expect(withBoth.headers['cache-control']).toContain('no-store');
      expect((await sessionRows())[0].updatedAt).toEqual(stale);

      // 세션 행이 없어도 access 쿠키는 만료까지 유효하다(헤더 accessToken과 같다).
      await prisma.refreshToken.deleteMany();
      const accessOnly = await me(access).expect(200);
      expect(accessOnly.body.id).toBe(userId);
      expect(accessOnly.headers['set-cookie']).toBeUndefined();
      await request(app.getHttpServer())
        .put('/me')
        .set('Origin', BOARD)
        .set('User-Agent', UA)
        .set('Cookie', access)
        .send({
          name: 'cookie-user',
          url: 'cookie_user',
          description: 'updated via access cookie',
          links: [],
        })
        .expect(204);
    });

    it('reissues both cookies from the session cookie when the access cookie is missing, expired or invalid', async () => {
      const loggedIn = await login(WWW).expect(200);
      const { access, session } = cookiesOf(loggedIn);
      const expired = jwt.sign(
        { id: userId, sessionId: 'unused', purpose: 'web-access' },
        { secret: accessSecret(), expiresIn: -1 },
      );
      for (const invalidAccess of [
        undefined,
        `${WEB_ACCESS_COOKIE}=${expired}`,
        `${access}tampered`,
        `${WEB_ACCESS_COOKIE}=${loggedIn.body.accessToken}`,
        `${WEB_ACCESS_COOKIE}=${valueOf(session)}`,
      ]) {
        const stale = new Date(Date.now() - 60 * 60 * 1000);
        await prisma.refreshToken.updateMany({
          where: { token: { startsWith: 'web-session:' } },
          data: { updatedAt: stale },
        });
        const response = await me(
          [session, invalidAccess].filter(Boolean).join('; '),
        ).expect(200);
        expect(response.body.id).toBe(userId);
        expect(response.headers['set-cookie']).toHaveLength(2);
        const reissued = cookiesOf(response);
        expect((await sessionRows())[0].updatedAt.getTime()).toBeGreaterThan(
          stale.getTime(),
        );
        // 새 access 쿠키만으로 다음 요청이 통과한다.
        const next = await me(reissued.access).expect(200);
        expect(next.headers['set-cookie']).toBeUndefined();
        // 다시 받은 session 쿠키도 같은 세션을 가리킨다.
        await restore(reissued.session).expect(200);
      }
      expect(await prisma.refreshToken.count()).toBe(
        // 로그인의 refreshToken 1 + 세션 1 + 위 restore가 만든 refreshToken 5
        7,
      );
    });

    it('handles concurrent requests that all arrive with an expired access cookie', async () => {
      const loggedIn = await login(WWW).expect(200);
      const { session } = cookiesOf(loggedIn);
      const responses = await Promise.all(
        Array.from({ length: 5 }, () => me(session)),
      );
      expect(responses.map((response) => response.status)).toEqual([
        200, 200, 200, 200, 200,
      ]);
      for (const response of responses) {
        await me(cookiesOf(response).access).expect(200);
      }
      expect(await sessionRows()).toHaveLength(1);
    });

    it('returns 401 when the access cookie is expired and the session is gone, and stays anonymous on public APIs', async () => {
      const loggedIn = await login(WWW).expect(200);
      const { session } = cookiesOf(loggedIn);
      const expired = `${WEB_ACCESS_COOKIE}=${jwt.sign(
        { id: userId, sessionId: 'unused', purpose: 'web-access' },
        { secret: accessSecret(), expiresIn: -1 },
      )}`;
      await me(expired).expect(401);
      await prisma.refreshToken.deleteMany();
      const rejected = await me(`${session}; ${expired}`).expect(401);
      expect(rejected.headers['set-cookie']).toBeUndefined();
      const target = await prisma.user.create({
        data: {
          provider: 'KAKAO',
          providerId: 'target',
          name: 'target',
          url: 'target',
          email: 'target@test.com',
        },
      });
      const profile = await request(app.getHttpServer())
        .get(`/users/${target.id}`)
        .set('Origin', BOARD)
        .set('User-Agent', UA)
        .set('Cookie', `${session}; ${expired}`)
        .expect(200);
      expect(profile.body.isFollowing).toBe(false);
    });

    it('personalizes optional-auth APIs with the access cookie alone', async () => {
      const loggedIn = await login(WWW).expect(200);
      const { access } = cookiesOf(loggedIn);
      const target = await prisma.user.create({
        data: {
          provider: 'KAKAO',
          providerId: 'target',
          name: 'target',
          url: 'target',
          email: 'target@test.com',
        },
      });
      await prisma.follow.create({
        data: { followerId: userId, followingId: target.id },
      });
      await prisma.refreshToken.deleteMany();
      const profile = (cookie: string, origin?: string) => {
        const call = request(app.getHttpServer())
          .get(`/users/${target.id}`)
          .set('User-Agent', UA)
          .set('Cookie', cookie);
        if (origin) call.set('Origin', origin);
        return call;
      };
      const personalized = await profile(access, BOARD).expect(200);
      expect(personalized.body.isFollowing).toBe(true);
      expect(personalized.headers['set-cookie']).toBeUndefined();
      expect(
        (await profile(`${access}tampered`, BOARD).expect(200)).body
          .isFollowing,
      ).toBe(false);
      await profile(access, 'https://evil.example').expect(403);
    });

    it('does not accept the access cookie as a header token or as a session cookie', async () => {
      const loggedIn = await login(WWW).expect(200);
      const { access } = cookiesOf(loggedIn);
      const token = valueOf(access);
      await request(app.getHttpServer())
        .get('/me')
        .set('Authorization', `Bearer ${token}`)
        .expect(401);
      await refresh(token).expect(401);
      await restore(`${WEB_REFRESH_COOKIE}=${token}`).expect(401);
      // /auth/refresh는 access 쿠키만으로는 토큰을 내주지 않는다.
      await restore(access).expect(401);
    });

    it.each([undefined, 'null', 'https://evil.example'])(
      'rejects access-cookie requests from an untrusted/missing Origin: %s',
      async (origin) => {
        const loggedIn = await login(WWW).expect(200);
        const { access, session } = cookiesOf(loggedIn);
        for (const cookie of [access, `${session}; ${access}`]) {
          const call = request(app.getHttpServer())
            .get('/me')
            .set('User-Agent', UA)
            .set('Cookie', cookie);
          if (origin) call.set('Origin', origin);
          const response = await call.expect(403);
          expect(response.headers['set-cookie']).toBeUndefined();
        }
        await me(access).expect(200);
      },
    );

    it('reissues both cookies on cookie and header refresh', async () => {
      const loggedIn = await login(WWW).expect(200);
      const { session } = cookiesOf(loggedIn);
      const restored = await restore(session).expect(200);
      expect(restored.headers['set-cookie']).toHaveLength(2);
      await me(cookiesOf(restored).access).expect(200);
      const renewed = await refresh(
        loggedIn.body.refreshToken,
        undefined,
        WWW,
      ).expect(200);
      expect(renewed.headers['set-cookie']).toHaveLength(2);
      await me(cookiesOf(renewed).access).expect(200);
    });

    it('clears both cookies on cookie-only and header logout', async () => {
      const first = await login(WWW).expect(200);
      const cookies = cookiesOf(first);
      expectCleared(
        await cookieLogout(`${cookies.session}; ${cookies.access}`).expect(204),
      );
      expect(await sessionRows()).toHaveLength(0);

      const second = await login(WWW).expect(200);
      const again = cookiesOf(second);
      const loggedOut = await request(app.getHttpServer())
        .post('/auth/logout')
        .set('Origin', WWW)
        .set('User-Agent', UA)
        .set('Cookie', `${again.session}; ${again.access}`)
        .set('Authorization', `Bearer ${second.body.refreshToken}`)
        .expect(204);
      expectCleared(loggedOut);
      expect(await sessionRows()).toHaveLength(0);
    });

    it('cleans up a leftover access cookie when logout or restore finds the session gone', async () => {
      const loggedIn = await login(WWW).expect(200);
      const { access, session } = cookiesOf(loggedIn);
      // 로그아웃과 access 쿠키 재발급이 겹쳐 세션은 폐기됐는데 쿠키가 남은 경우.
      await prisma.refreshToken.deleteMany();
      await me(`${session}; ${access}`).expect(200);
      expectCleared(await cookieLogout(`${session}; ${access}`).expect(401));
      expectCleared(await cookieLogout(access).expect(401));
      expectCleared(await restore(`${session}; ${access}`).expect(401));
      // Origin을 통과하지 못한 요청은 쿠키를 지우지 못한다.
      const untrusted = await cookieLogout(
        `${session}; ${access}`,
        'https://evil.example',
      ).expect(403);
      expect(untrusted.headers['set-cookie']).toBeUndefined();
    });

    it("keeps account B's cookies when account A logs out with a header", async () => {
      const accountA = await login(WWW).expect(200);
      await prisma.user.create({
        data: {
          provider: 'KAKAO',
          providerId: 'second-user',
          name: 'second-user',
          url: 'second-user',
          email: 'second@test.com',
        },
      });
      const spy = jest.spyOn(auth, 'getKakaoProfile').mockResolvedValue({
        kakaoId: 'second-user',
        email: 'second@test.com',
      });
      let accountB: request.Response;
      try {
        accountB = await login(BOARD).expect(200);
      } finally {
        spy.mockResolvedValue({
          kakaoId: 'web-session-test',
          email: 'web-session@test.com',
        });
      }
      const cookiesB = cookiesOf(accountB);
      // session 쿠키 없이 access 쿠키만 남아 있어도 다른 계정 것이면 지우지 않는다.
      const loggedOut = await request(app.getHttpServer())
        .post('/auth/logout')
        .set('Origin', WWW)
        .set('User-Agent', UA)
        .set('Cookie', cookiesB.access)
        .set('Authorization', `Bearer ${accountA.body.refreshToken}`)
        .expect(204);
      expect(loggedOut.headers['set-cookie']).toBeUndefined();
      await me(cookiesB.access).expect(200);
      await restore(cookiesB.session).expect(200);
    });

    it('clears the login cookies on withdrawal, but not those of another account', async () => {
      const other = await prisma.user.create({
        data: {
          provider: 'KAKAO',
          providerId: 'second-user',
          name: 'second-user',
          url: 'second-user',
          email: 'second@test.com',
        },
      });
      const loggedIn = await login(WWW).expect(200);
      const { access, session } = cookiesOf(loggedIn);
      const withdrawOther = await request(app.getHttpServer())
        .delete('/me')
        .set('Origin', WWW)
        .set('User-Agent', UA)
        .set('Cookie', `${session}; ${access}`)
        .set('Authorization', `Bearer ${jwt.sign({ id: other.id })}`)
        .expect(204);
      expect(withdrawOther.headers['set-cookie']).toBeUndefined();
      await me(access).expect(200);

      const withdrawn = await request(app.getHttpServer())
        .delete('/me')
        .set('Origin', WWW)
        .set('User-Agent', UA)
        .set('Cookie', `${session}; ${access}`)
        .expect(204);
      expectCleared(withdrawn);
      expect(await prisma.user.count()).toBe(0);
      await restore(session).expect(401);
    });
  });
});
