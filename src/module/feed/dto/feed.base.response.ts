import { ApiProperty } from '@nestjs/swagger';

export class FeedBaseResponse {
  @ApiProperty()
  id: string;

  @ApiProperty()
  title: string;

  @ApiProperty({ example: 'feed/UUID.webp' })
  thumbnail: string;

  @ApiProperty()
  likeCount: number;

  @ApiProperty()
  viewCount: number;

  @ApiProperty({ description: '19금 여부' })
  isAdult: boolean;

  @ApiProperty({
    description:
      '성인 인증이 필요해 가려진 상태. true면 이미지는 대체 이미지, 본문·태그는 빈 값',
  })
  isRestricted: boolean;
}

export class FeedResponse extends FeedBaseResponse {
  @ApiProperty({ type: 'string', isArray: true, example: ['feed/UUID.webp'] })
  cards: string[];

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  content: string;

  @ApiProperty()
  tags: string[];
}
