import {
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService, JwtSignOptions } from '@nestjs/jwt';
import { createHmac, randomUUID } from 'crypto';
import { CookieOptions, Request, Response } from 'express';
import type { IncomingHttpHeaders } from 'http';
import {
  getAuthOrigins,
  getSessionCookieOptions,
  WEB_ACCESS_COOKIE,
  WEB_REFRESH_COOKIE,
} from 'src/common/config/auth.config';
import { UserWriter } from '../user/repository/user.writer';
import { ClientInfo } from 'src/shared/types/client-info';
import { readClientInfo } from 'src/core/middleware/client-info.middleware';

export type WebSession = {
  userId: string;
  sessionId: string;
  token: string;
  expiresAt: Date;
};

type SessionPayload = {
  id: string;
  sessionId: string;
  purpose: 'web-session';
  exp: number;
  iat: number;
};

type AccessPayload = {
  id: string;
  sessionId: string;
  purpose: 'web-access';
  exp: number;
  iat: number;
};

/**
 * 웹(www·board) 쿠키 로그인.
 *
 * 헤더 인증의 accessToken·refreshToken과 같은 구조를 쿠키 두 개로 둔다.
 * - access 쿠키(grimity_access): 일반 API 인증. 서명·만료만 확인하고 DB를 보지 않는다. 수명 JWT_EXPIRES_IN.
 * - refresh 쿠키(grimity_refresh): access 쿠키를 다시 받을 때와 /auth/refresh·/auth/logout에서만 쓴다.
 *   DB의 세션 행(RefreshToken, token = web-session:<id>)을 확인한다. 수명 JWT_REFRESH_EXPIRES_IN.
 *
 * access 쿠키가 없거나 만료되면 서버가 refresh 쿠키로 세션을 확인하고 두 쿠키를 응답에 다시 심는다.
 * 그래서 쿠키만 쓰는 클라이언트는 갱신 요청을 따로 보내지 않아도 된다.
 */
@Injectable()
export class WebSessionService {
  private readonly secret: string;
  private readonly accessSecret: string;
  private readonly expiresIn: JwtSignOptions['expiresIn'];
  /** access 쿠키 수명(초). refresh 쿠키보다 길 수 없다. */
  private readonly accessTtl: number;
  private readonly origins: string[];
  private readonly cookieOptions: CookieOptions;

  constructor(
    config: ConfigService,
    private readonly jwt: JwtService,
    private readonly writer: UserWriter,
  ) {
    // Domain separation prevents a cookie JWT from being used as an access or
    // legacy refresh token, even when deployments reuse their JWT secrets.
    this.secret = createHmac(
      'sha256',
      config.getOrThrow<string>('JWT_REFRESH_SECRET'),
    )
      .update('grimity:web-session:v1')
      .digest('hex');
    this.accessSecret = createHmac(
      'sha256',
      config.getOrThrow<string>('JWT_SECRET'),
    )
      .update('grimity:web-access:v1')
      .digest('hex');
    this.expiresIn = config.getOrThrow<JwtSignOptions['expiresIn']>(
      'JWT_REFRESH_EXPIRES_IN',
    );
    const sessionTtl = this.lifetime(this.expiresIn, 'JWT_REFRESH_EXPIRES_IN');
    // access 쿠키가 refresh 쿠키보다 오래 남으면 쿠키로 로그아웃할 수 없는 로그인이 생긴다.
    this.accessTtl = Math.min(
      this.lifetime(
        config.getOrThrow<JwtSignOptions['expiresIn']>('JWT_EXPIRES_IN'),
        'JWT_EXPIRES_IN',
      ),
      sessionTtl,
    );
    this.origins = getAuthOrigins(config);
    this.cookieOptions = getSessionCookieOptions(config);
  }

  /** '1h'·'30d' 같은 만료 설정을 초로 바꾼다. */
  private lifetime(expiresIn: JwtSignOptions['expiresIn'], name: string) {
    const probe = this.jwt.decode<{ exp?: number; iat: number }>(
      this.jwt.sign({}, { secret: 'lifetime-probe', expiresIn }),
    );
    if (!probe.exp || probe.exp <= probe.iat) {
      throw new Error(`${name} must be a positive duration`);
    }
    return probe.exp - probe.iat;
  }

  isBrowserRequest(request: Request): boolean {
    return (
      request.clientInfo?.type === 'WEB' &&
      this.origins.includes(request.get('Origin') ?? '')
    );
  }

  /** 쿠키 인증은 허용한 웹 Origin에서만 받는다(CSRF 방어). */
  private requireBrowser(request: Request): ClientInfo {
    request.clientInfo ??= readClientInfo(request);
    if (!request.clientInfo || !this.isBrowserRequest(request)) {
      throw new ForbiddenException(
        'A trusted web origin is required for cookie authentication',
      );
    }
    return request.clientInfo;
  }

  /** 로그인 쿠키(access·session)가 하나라도 있는지. */
  hasCookie(request: Request): boolean {
    return (
      this.readCookie(request) !== undefined ||
      this.readCookie(request, WEB_ACCESS_COOKIE) !== undefined
    );
  }

  /**
   * 일반 API의 쿠키 인증.
   * access 쿠키가 유효하면 DB를 보지 않는다. 없거나 만료됐을 때만 refresh 쿠키로
   * 세션을 확인하고, 두 쿠키를 응답에 다시 심는다.
   */
  async authenticateRequest(
    request: Request,
    response: Response,
  ): Promise<{ userId: string }> {
    const access = this.readCookie(request, WEB_ACCESS_COOKIE);
    const session = this.readCookie(request);
    // Missing credentials keep the existing 401, including native clients.
    if (!access && !session) throw new UnauthorizedException();
    const client = this.requireBrowser(request);
    const payload = this.decodeAccess(access);
    if (payload) return { userId: payload.id };
    const restored = await this.restore(session, client);
    this.writeCookies(response, restored);
    return restored;
  }

  /**
   * /auth/refresh·/auth/logout의 쿠키 인증. access 쿠키는 보지 않고 항상 세션을 확인한다.
   * 세션이 만료됐거나 폐기됐으면 남은 쿠키를 지운다. access 쿠키만 남아 로그인된 것처럼 보이는 상태
   * (로그아웃과 access 쿠키 재발급이 겹친 경우)를 로그아웃·복원 요청으로 정리할 수 있게 한다.
   */
  async authenticateSession(
    request: Request,
    response: Response,
  ): Promise<WebSession> {
    const token = this.readCookie(request);
    if (!token && !this.readCookie(request, WEB_ACCESS_COOKIE)) {
      // Missing credentials keep the existing 401, including native clients.
      throw new UnauthorizedException();
    }
    const client = this.requireBrowser(request);
    try {
      return await this.restore(token, client);
    } catch (error) {
      if (error instanceof UnauthorizedException) this.clearCookies(response);
      throw error;
    }
  }

  /**
   * 전역 소켓 연결의 쿠키 인증. 연결 요청(handshake)의 헤더로 확인한다.
   *
   * - 로그인 쿠키가 없으면 null(호출한 쪽이 기존 '토큰 없음'으로 처리한다).
   * - WebSocket에는 CORS가 없어 다른 사이트도 사용자의 쿠키로 연결을 열 수 있다. 그래서 Origin을 직접 확인한다.
   * - access 쿠키가 유효하면 DB를 보지 않는다. 만료됐으면 refresh 쿠키로 세션을 확인한다.
   *   연결 응답에는 쿠키를 심을 수 없어서, access 쿠키는 다음 HTTP 요청에서 다시 받는다.
   */
  async authenticateHandshake(
    headers: IncomingHttpHeaders,
    ip: string,
  ): Promise<{ userId: string } | null> {
    const access = this.readCookieHeader(headers.cookie, WEB_ACCESS_COOKIE);
    const refresh = this.readCookieHeader(headers.cookie, WEB_REFRESH_COOKIE);
    if (!access && !refresh) return null;
    const client = readClientInfo({ headers, ip } as Request);
    if (
      client?.type !== 'WEB' ||
      !this.origins.includes(headers.origin ?? '')
    ) {
      throw new ForbiddenException(
        'A trusted web origin is required for cookie authentication',
      );
    }
    const payload = this.decodeAccess(access);
    if (payload) return { userId: payload.id };
    return this.restore(refresh, client);
  }

  readCookie(request: Request, name = WEB_REFRESH_COOKIE): string | undefined {
    return this.readCookieHeader(request.headers.cookie, name);
  }

  private readCookieHeader(
    header: string | undefined,
    name: string,
  ): string | undefined {
    const values = (header ?? '')
      .split(';')
      .map((part) => part.trim())
      .filter((part) => part.startsWith(`${name}=`));
    // Reject ambiguous same-name cookies instead of choosing an attacker-
    // controlled parent-domain cookie over the host-only cookie.
    if (values.length !== 1) return undefined;
    try {
      return decodeURIComponent(values[0].slice(name.length + 1));
    } catch {
      return undefined;
    }
  }

  private key(sessionId: string): string {
    return `web-session:${sessionId}`;
  }

  private issue(userId: string, sessionId: string): WebSession {
    const token = this.jwt.sign(
      { id: userId, sessionId, purpose: 'web-session' },
      { secret: this.secret, algorithm: 'HS256', expiresIn: this.expiresIn },
    );
    const payload = this.jwt.decode<SessionPayload>(token);
    if (!payload.exp || payload.exp <= payload.iat) {
      throw new Error('JWT_REFRESH_EXPIRES_IN must be a positive duration');
    }
    return {
      userId,
      sessionId,
      token,
      expiresAt: new Date(payload.exp * 1000),
    };
  }

  private issueAccess(session: WebSession) {
    const token = this.jwt.sign(
      {
        id: session.userId,
        sessionId: session.sessionId,
        purpose: 'web-access',
      },
      {
        secret: this.accessSecret,
        algorithm: 'HS256',
        expiresIn: this.accessTtl,
      },
    );
    const payload = this.jwt.decode<AccessPayload>(token);
    return { token, expiresAt: new Date(payload.exp * 1000) };
  }

  private decode(
    token?: string,
    ignoreExpiration = false,
  ): SessionPayload | null {
    if (!token) return null;
    try {
      const payload = this.jwt.verify<SessionPayload>(token, {
        secret: this.secret,
        algorithms: ['HS256'],
        ignoreExpiration,
      });
      if (
        payload.purpose !== 'web-session' ||
        typeof payload.id !== 'string' ||
        typeof payload.sessionId !== 'string' ||
        !/^[0-9a-f-]{36}$/.test(payload.sessionId) ||
        !Number.isFinite(payload.exp)
      )
        return null;
      return payload;
    } catch {
      return null;
    }
  }

  private decodeAccess(
    token?: string,
    ignoreExpiration = false,
  ): AccessPayload | null {
    if (!token) return null;
    try {
      const payload = this.jwt.verify<AccessPayload>(token, {
        secret: this.accessSecret,
        algorithms: ['HS256'],
        ignoreExpiration,
      });
      if (
        payload.purpose !== 'web-access' ||
        typeof payload.id !== 'string' ||
        !Number.isFinite(payload.exp)
      )
        return null;
      return payload;
    } catch {
      return null;
    }
  }

  async create(userId: string, client: ClientInfo): Promise<WebSession> {
    const session = this.issue(userId, randomUUID());
    await this.writer.createRefreshToken({
      ...client,
      userId,
      refreshToken: this.key(session.sessionId),
      deviceId: null,
    });
    return session;
  }

  async renew(
    userId: string,
    sessionId: string,
    client: ClientInfo,
  ): Promise<WebSession> {
    const session = this.issue(userId, sessionId);
    const payload = this.jwt.decode<SessionPayload>(session.token);
    const cutoff = new Date(Date.now() - (payload.exp - payload.iat) * 1000);
    // A conditional update cannot recreate a session deleted by logout.
    const touched = await this.writer.touchWebSession(
      userId,
      this.key(sessionId),
      client,
      cutoff,
    );
    if (!touched) throw new UnauthorizedException('Expired web session');
    return session;
  }

  async restore(
    token: string | undefined,
    client: ClientInfo,
  ): Promise<WebSession> {
    const payload = this.decode(token);
    if (!payload) throw new UnauthorizedException('Invalid web session');
    return this.renew(payload.id, payload.sessionId, client);
  }

  /**
   * 요청의 로그인 쿠키가 이 사용자 것인지. 쿠키가 없으면 true(지워도 달라지는 것이 없다).
   * 다른 계정의 쿠키를 헤더 로그아웃이 건드리지 않게 하는 데 쓴다.
   */
  ownsCookies(request: Request, userId: string): boolean {
    const session = this.readCookie(request);
    const access = this.readCookie(request, WEB_ACCESS_COOKIE);
    if (!session && !access) return true;
    const owner =
      this.decode(session, true)?.id ?? this.decodeAccess(access, true)?.id;
    return owner === userId;
  }

  async revoke(userId: string, sessionId: string) {
    await this.writer.deleteRefreshToken(userId, this.key(sessionId));
  }

  async revokeCookie(token: string | undefined) {
    // Expired cookies can still identify a session to revoke on logout.
    const payload = this.decode(token, true);
    if (payload) await this.revoke(payload.id, payload.sessionId);
  }

  /** refresh 쿠키와, 그 세션의 access 쿠키를 함께 심는다. */
  writeCookies(response: Response, session: WebSession) {
    response.cookie(WEB_REFRESH_COOKIE, session.token, {
      ...this.cookieOptions,
      expires: session.expiresAt,
      maxAge: Math.max(0, session.expiresAt.getTime() - Date.now()),
    });
    const access = this.issueAccess(session);
    response.cookie(WEB_ACCESS_COOKIE, access.token, {
      ...this.cookieOptions,
      expires: access.expiresAt,
      maxAge: Math.max(0, access.expiresAt.getTime() - Date.now()),
    });
  }

  clearCookies(response: Response) {
    response.clearCookie(WEB_REFRESH_COOKIE, this.cookieOptions);
    response.clearCookie(WEB_ACCESS_COOKIE, this.cookieOptions);
  }
}
