import { ConfigService } from '@nestjs/config';
import { CorsOptionsDelegate } from '@nestjs/common/interfaces/external/cors-options.interface';
import { CookieOptions, Request } from 'express';
import type { IncomingMessage } from 'http';

// 웹 로그인 쿠키는 둘이다.
// - grimity_access: accessToken 역할. 서명만 확인하고 DB를 보지 않는다. 수명은 JWT_EXPIRES_IN.
// - grimity_refresh: refreshToken 역할. DB의 세션 행을 확인한다. 수명은 JWT_REFRESH_EXPIRES_IN.
export const WEB_REFRESH_COOKIE = 'grimity_refresh';
export const WEB_ACCESS_COOKIE = 'grimity_access';

export function getAuthOrigins(config: ConfigService): string[] {
  const origins = config
    .get<string>(
      'AUTH_ALLOWED_ORIGINS',
      'https://www.grimity.com,https://board.grimity.com,https://grimity.com',
    )
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  if (
    !origins.length ||
    origins.some((origin) => {
      try {
        const url = new URL(origin);
        return (
          origin.includes('*') ||
          !['http:', 'https:'].includes(url.protocol) ||
          url.origin !== origin
        );
      } catch {
        return true;
      }
    })
  ) {
    throw new Error(
      'AUTH_ALLOWED_ORIGINS must contain explicit HTTP(S) origins',
    );
  }
  return [...new Set(origins)];
}

export function createCorsOptions(
  config: ConfigService,
): CorsOptionsDelegate<Request> {
  const origins = getAuthOrigins(config);
  return (request, callback) => {
    const origin = request.get('Origin');
    const trusted = origins.includes(origin ?? '');
    // Preserve legacy non-credentialed clients on every origin. Only trusted
    // websites may read credentialed responses; cookie auth checks Origin too.
    request.res?.vary('Origin');
    callback(null, {
      origin: trusted ? origin : '*',
      credentials: trusted,
      methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    });
  };
}

let socketOrigins: string[] | undefined;

/**
 * 소켓 게이트웨이의 CORS. HTTP API와 같은 규칙이다: 허용한 Origin에는 그 Origin과 credentials를,
 * 그 외에는 기존처럼 `*`를 돌려준다.
 *
 * 브라우저는 WebSocket 연결에 CORS를 적용하지 않는다. 이 설정은 socket.io의 HTTP long-polling 요청에만 쓰인다.
 * 폴링으로 쿠키를 보내려면(클라이언트 withCredentials) `*`가 아니라 정확한 Origin과 credentials가 필요하다.
 * 게이트웨이 데코레이터는 ConfigService를 쓸 수 없어 첫 요청 때 환경변수에서 목록을 읽는다.
 */
export function socketCorsOptions(
  request: IncomingMessage,
  callback: (
    error: Error | null,
    options?: { origin: string; credentials: boolean; methods: string[] },
  ) => void,
) {
  socketOrigins ??= getAuthOrigins({
    get: (key: string, fallback: string) => process.env[key] ?? fallback,
  } as unknown as ConfigService);
  const origin = request.headers.origin;
  const trusted = origin !== undefined && socketOrigins.includes(origin);
  callback(null, {
    origin: trusted ? origin : '*',
    credentials: trusted,
    methods: ['GET', 'POST'],
  });
}

export function getSessionCookieOptions(config: ConfigService): CookieOptions {
  const secureValue = config.get<string>('AUTH_COOKIE_SECURE', 'true');
  if (!['true', 'false'].includes(secureValue)) {
    throw new Error('AUTH_COOKIE_SECURE must be true or false');
  }
  const secure = secureValue === 'true';
  const sameSite = config.get<string>('AUTH_COOKIE_SAME_SITE', 'lax');
  if (!['lax', 'strict', 'none'].includes(sameSite)) {
    throw new Error('AUTH_COOKIE_SAME_SITE must be lax, strict or none');
  }
  if (
    !secure &&
    (sameSite === 'none' || config.get('NODE_ENV') === 'production')
  ) {
    throw new Error(
      'Secure cookies are required in production and for SameSite=None',
    );
  }
  return {
    httpOnly: true,
    secure,
    sameSite: sameSite as 'lax' | 'strict' | 'none',
    // Both websites call the same API host; no parent-domain cookie is needed.
    path: '/',
  };
}
