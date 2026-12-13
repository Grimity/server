import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Request, Response } from 'express';
import { ConfigService } from '@nestjs/config';
import type { RefreshTokenPayload } from 'src/module/auth/types/refresh-token';
import { WebSessionService } from 'src/module/auth/web-session.service';

@Injectable()
export class JwtRefreshGuard implements CanActivate {
  constructor(
    private jwtService: JwtService,
    private configService: ConfigService,
    private webSessions: WebSessionService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<Request>();
    if (request.headers.authorization === undefined) {
      request.webSession = await this.webSessions.authenticateSession(
        request,
        context.switchToHttp().getResponse<Response>(),
      );
      request.user = { id: request.webSession.userId };
      return true;
    }
    const token = this.extractTokenFromHeader(request);

    if (!token) {
      throw new UnauthorizedException();
    }

    try {
      const payload = (await this.jwtService.verifyAsync(token, {
        secret: this.configService.get('JWT_REFRESH_SECRET'),
      })) as RefreshTokenPayload;
      if (!request.clientInfo) {
        throw Error;
      }

      if (
        payload.type !== request.clientInfo.type ||
        payload.device !== request.clientInfo.device ||
        payload.model !== request.clientInfo.model
      ) {
        throw Error;
      }
      request.refreshToken = token;
      request.user = { id: payload.id };
    } catch {
      throw new UnauthorizedException();
    }
    return true;
  }

  private extractTokenFromHeader(request: Request): string | undefined {
    const [type, token] = request.headers.authorization?.split(' ') ?? [];
    return type === 'Bearer' ? token : undefined;
  }
}
