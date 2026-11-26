import { ApiProperty } from '@nestjs/swagger';
import { BoardLinkPermission } from '@prisma/client';
import { CursorResponse } from 'src/shared/response/cursor.response';

export const boardPermissions = ['EDIT'] as const;
export type BoardPermission = (typeof boardPermissions)[number];

export const boardMemberTypes = ['USER', 'GUEST'] as const;
export type BoardMemberType = (typeof boardMemberTypes)[number];

export class BoardMemberResponse {
  @ApiProperty({
    description: '보드 참여자 ID. 로그인 사용자와 게스트 모두 이 값으로 구분',
  })
  id: string;

  @ApiProperty({
    description: '로그인 사용자의 userId. 게스트는 null',
    nullable: true,
    type: 'string',
  })
  userId: string | null;

  @ApiProperty({ enum: boardMemberTypes, enumName: 'BoardMemberType' })
  type: BoardMemberType;

  @ApiProperty()
  name: string;

  @ApiProperty({
    example: 'https://image.grimity.com/profile/{UUID}.jpg',
    nullable: true,
    type: 'string',
  })
  image: string | null;

  @ApiProperty({
    description: '로그인 사용자의 프로필 URL(@아이디). 게스트는 null',
    nullable: true,
    type: 'string',
  })
  url: string | null;
}

export class JoinBoardResponse {
  @ApiProperty()
  id: string;

  @ApiProperty()
  title: string;

  @ApiProperty({ enum: boardPermissions, enumName: 'BoardPermission' })
  permission: BoardPermission;

  @ApiProperty({ enum: BoardLinkPermission, enumName: 'BoardLinkPermission' })
  linkPermission: BoardLinkPermission;

  @ApiProperty({ type: BoardMemberResponse })
  member: BoardMemberResponse;

  @ApiProperty({
    description:
      '보드 소유자 여부. 소유자의 지우개는 모든 사람의 그림을 지웁니다.',
  })
  isOwner: boolean;

  @ApiProperty({
    description:
      '로그인 사용자가 이전 게스트 토큰을 보내 이번 요청에서 계정에 연결된 게스트의 참여자 ID. 연결하지 않았으면 null',
    nullable: true,
    type: 'string',
  })
  claimedGuestId: string | null;

  @ApiProperty({
    description:
      '보드 소켓 연결에 쓰는 토큰. 비로그인 사용자는 저장해 두었다가 다시 입장할 때 보냅니다.',
  })
  boardToken: string;
}

export const boardStrokeTools = ['pen', 'eraser'] as const;
export const boardEraseScopes = ['own', 'all'] as const;

export class BoardBrushResponse {
  @ApiProperty()
  id: string;

  @ApiProperty()
  version: number;
}

export class BoardStrokeResponse {
  @ApiProperty({ description: '획 스키마 버전' })
  v: number;

  @ApiProperty({ description: '클라이언트가 만든 획 ID' })
  id: string;

  @ApiProperty({ description: '보드 안의 변경 순서. 작은 것부터 그립니다.' })
  seq: number;

  @ApiProperty({ description: '작성자 BoardMember.id' })
  authorId: string;

  @ApiProperty({ enum: boardStrokeTools, enumName: 'BoardStrokeTool' })
  tool: (typeof boardStrokeTools)[number];

  @ApiProperty({ type: BoardBrushResponse })
  brush: BoardBrushResponse;

  @ApiProperty({ example: '#35373c' })
  color: string;

  @ApiProperty()
  size: number;

  @ApiProperty({ enum: boardEraseScopes, enumName: 'BoardEraseScope' })
  eraseScope: (typeof boardEraseScopes)[number];

  @ApiProperty({
    type: [String],
    description: 'points 한 점의 값 순서',
    example: ['x', 'y', 'pressure', 't', 'tiltX', 'tiltY'],
  })
  channels: string[];

  @ApiProperty({
    type: [Number],
    description: 'channels 길이 × 점 개수만큼의 숫자',
  })
  points: number[];
}

export class BoardSnapshotResponse {
  @ApiProperty({
    description:
      '이 페이지를 읽기 직전의 마지막 변경 순서. 첫 페이지의 값 이후 변경을 소켓으로 이어 받습니다.',
  })
  lastSeq: number;

  @ApiProperty({
    type: [BoardStrokeResponse],
    description: '지금 보이는 획. seq 오름차순',
  })
  strokes: BoardStrokeResponse[];

  @ApiProperty({
    description: '다음 페이지의 cursor. 마지막 페이지면 null',
    nullable: true,
    type: 'number',
  })
  nextCursor: number | null;
}

export class BoardSettingsResponse {
  @ApiProperty()
  id: string;

  @ApiProperty()
  title: string;

  @ApiProperty({ enum: BoardLinkPermission, enumName: 'BoardLinkPermission' })
  linkPermission: BoardLinkPermission;
}

export class BoardParticipantResponse extends BoardMemberResponse {
  @ApiProperty()
  isOwner: boolean;
}

export class BoardParticipantsResponse {
  @ApiProperty({
    type: [BoardParticipantResponse],
    description:
      '획을 하나라도 그린 참여자(숨긴 획 포함)와 소유자. 소유자가 먼저, 나머지는 처음 들어온 순서. 탈퇴한 사용자는 빠집니다.',
  })
  participants: BoardParticipantResponse[];
}

export class BoardUserResponse {
  @ApiProperty({ description: 'userId' })
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ nullable: true, type: 'string' })
  image: string | null;

  @ApiProperty({ description: '프로필 URL(@아이디)' })
  url: string;
}

export class BoardInvitesResponse {
  @ApiProperty({
    type: [BoardUserResponse],
    description: '개별 초대한 사용자. 최근에 초대한 순서',
  })
  users: BoardUserResponse[];
}

export class MyBoardResponse {
  @ApiProperty()
  id: string;

  @ApiProperty()
  title: string;

  @ApiProperty()
  isOwner: boolean;

  @ApiProperty({ type: BoardUserResponse })
  owner: BoardUserResponse;

  @ApiProperty({
    description:
      '소유자를 뺀, 획을 하나라도 그린 참여자 수. "소유자 외 N명"에 씁니다.',
  })
  otherParticipantCount: number;

  @ApiProperty({
    description:
      '그림이 있는 곳을 담은 썸네일 URL. 아직 없거나 그림이 없으면 null',
    nullable: true,
    type: 'string',
  })
  thumbnail: string | null;

  @ApiProperty({ description: '마지막으로 그림이나 설정이 바뀐 시각' })
  updatedAt: Date;
}

export class MyBoardsResponse extends CursorResponse {
  @ApiProperty({
    type: [MyBoardResponse],
    description:
      '내가 만들었거나 들어갔거나 초대받은 보드 중 지금 들어갈 수 있는 것. 최근에 들어간 순서',
  })
  boards: MyBoardResponse[];
}

export class BoardThumbnailUploadUrlResponse {
  @ApiProperty({
    description:
      '이 보드의 썸네일을 방금 다른 참여자가 올려서 이번에는 건너뜀. true면 uploadUrl·imageName이 null이고 retryAfterMs 뒤에 다시 요청합니다.',
  })
  skipped: boolean;

  @ApiProperty({
    nullable: true,
    type: 'number',
    description: '건너뛰었을 때 다시 요청할 수 있기까지 남은 시간(ms)',
  })
  retryAfterMs: number | null;

  @ApiProperty({
    nullable: true,
    type: 'string',
    description: '이 주소로 PUT(Content-Type: image/webp)',
  })
  uploadUrl: string | null;

  @ApiProperty({
    nullable: true,
    type: 'string',
    description: '업로드한 뒤 썸네일 저장 API에 보낼 이름',
    example: 'v2/board-thumbnail/{boardId}/{UUID}_480x480.webp',
  })
  imageName: string | null;
}
