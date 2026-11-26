import { ApiProperty } from '@nestjs/swagger';
import { BoardLinkPermission } from '@prisma/client';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  ValidateIf,
  Max,
  Min,
} from 'class-validator';
import { Transform } from 'class-transformer';

export const BOARD_TITLE_MAX_LENGTH = 50;
export const MY_BOARDS_MAX_SIZE = 50;

export class JoinBoardRequest {
  @ApiProperty({
    required: false,
    description:
      '이전 입장에서 받은 보드 토큰. 비로그인 사용자가 같은 게스트 신원(내 그림)을 유지하려면 보냅니다. 만료돼도 됩니다.',
  })
  @IsOptional()
  @IsString()
  boardToken?: string;
}

export class BoardSnapshotQuery {
  @ApiProperty({
    required: false,
    description: '이전 응답의 nextCursor. 처음에는 보내지 않습니다.',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  cursor?: number;
}

export class UpdateBoardRequest {
  @ApiProperty({
    required: false,
    minLength: 1,
    maxLength: BOARD_TITLE_MAX_LENGTH,
    description: `보드 제목. 앞뒤 공백을 지우고 1~${BOARD_TITLE_MAX_LENGTH}자`,
  })
  @IsOptional()
  // 공용 TrimString은 값이 없으면 ''로 바꿔 선택값을 검사하게 되므로 문자열만 다듬는다.
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @Length(1, BOARD_TITLE_MAX_LENGTH)
  title?: string;

  @ApiProperty({
    required: false,
    enum: BoardLinkPermission,
    enumName: 'BoardLinkPermission',
    description:
      'NONE: 소유자와 초대한 사람만 들어올 수 있습니다. EDIT: 링크가 있으면 누구나(게스트 포함) 들어와 그릴 수 있습니다.',
  })
  @IsOptional()
  @IsEnum(BoardLinkPermission)
  linkPermission?: BoardLinkPermission;
}

export class MyBoardsQuery {
  @ApiProperty({
    required: false,
    description: '이전 응답의 nextCursor. 처음에는 보내지 않습니다.',
  })
  @IsOptional()
  @IsString()
  cursor?: string;

  @ApiProperty({
    required: false,
    minimum: 1,
    maximum: MY_BOARDS_MAX_SIZE,
    description: '기본 20',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(MY_BOARDS_MAX_SIZE)
  size?: number;
}

/** 썸네일 이미지 키. 업로드 URL 발급 API가 돌려준 값만 받는다. */
export const BOARD_THUMBNAIL_KEY_PATTERN =
  /^v2\/board-thumbnail\/[0-9a-f-]{36}\/[0-9a-f-]{36}_\d+x\d+\.webp$/;

export class UpdateBoardThumbnailRequest {
  @ApiProperty({
    nullable: true,
    type: 'string',
    description:
      '업로드 URL 발급 API의 imageName. 그림이 모두 지워졌으면 null을 보내 썸네일을 비웁니다.',
  })
  @ValidateIf((_, value) => value !== null)
  @IsString()
  @Matches(BOARD_THUMBNAIL_KEY_PATTERN)
  imageName: string | null;

  @ApiProperty({
    description:
      '이 썸네일이 반영한 마지막 변경 순서(seq). 지금 썸네일보다 오래됐으면 무시합니다.',
  })
  @IsInt()
  @Min(0)
  seq: number;
}

export class BoardThumbnailUploadUrlRequest {
  @ApiProperty({
    required: false,
    description:
      '보드를 떠나거나 탭을 가리며 마지막 그림을 올릴 때 true. 이때는 보드당 업로드 간격 제한을 받지 않습니다.',
  })
  @IsOptional()
  @IsBoolean()
  leaving?: boolean;
}
