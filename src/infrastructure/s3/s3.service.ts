import { Injectable } from '@nestjs/common';
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { ConfigService } from '@nestjs/config';

@Injectable()
export class S3Service {
  private configService: ConfigService;
  private s3Client: S3Client;
  constructor(configService: ConfigService) {
    this.configService = configService;
    this.s3Client = new S3Client(S3Service.clientOptions(configService));
  }

  /**
   * S3_ENDPOINT가 없으면 AWS 기본값(리전·자격 증명은 SDK 기본 체인: AWS_REGION, AWS_PROFILE 등)을 쓴다.
   * 있으면 MinIO 같은 S3 호환 저장소(로컬 개발)로 보낸다. 이때 자격 증명은 S3_ACCESS_KEY_ID·S3_SECRET_ACCESS_KEY로 받는다
   * (AWS_PROFILE이 있으면 SDK가 AWS_ACCESS_KEY_ID 환경변수를 무시하기 때문이다).
   */
  private static clientOptions(config: ConfigService) {
    const endpoint = config.get<string>('S3_ENDPOINT');
    if (!endpoint) return {};
    return {
      endpoint,
      // MinIO는 버킷을 하위 도메인이 아니라 경로로 받는다.
      forcePathStyle: true,
      region: config.get<string>('AWS_REGION') ?? 'ap-northeast-2',
      credentials: {
        accessKeyId: config.getOrThrow<string>('S3_ACCESS_KEY_ID'),
        secretAccessKey: config.getOrThrow<string>('S3_SECRET_ACCESS_KEY'),
      },
    };
  }

  async createImageUploadUrl(key: string) {
    const command = new PutObjectCommand({
      Bucket: this.configService.get('AWS_IMAGE_BUCKET_NAME'),
      Key: key,
    });
    return await getSignedUrl(this.s3Client, command, { expiresIn: 600 });
  }
}
