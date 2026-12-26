import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Common, IdentityVerificationClient } from '@portone/server-sdk';

@Injectable()
export class PortOneService {
  private readonly client: ReturnType<typeof IdentityVerificationClient>;
  private readonly acceptsAnyChannel: boolean;

  constructor(configService: ConfigService) {
    const nodeEnv = configService.get<string>('NODE_ENV');
    this.acceptsAnyChannel = nodeEnv === 'development' || nodeEnv === 'test';
    this.client = IdentityVerificationClient({
      secret: configService.getOrThrow<string>('PORTONE_API_SECRET'),
    });
  }

  async getIdentityVerification(identityVerificationId: string) {
    return await this.client.getIdentityVerification({
      identityVerificationId,
    });
  }

  isAcceptedChannel(channel: Common.SelectedChannel | undefined) {
    return this.acceptsAnyChannel || channel?.type === 'LIVE';
  }
}
