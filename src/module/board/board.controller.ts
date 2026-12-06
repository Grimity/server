import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiCookieAuth,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from 'src/core/decorator';
import { JwtGuard } from 'src/core/guard';
import { IdResponse } from 'src/shared/response/id.response';
import { BoardService } from './board.service';
import {
  BoardSnapshotQuery,
  BoardThumbnailUploadUrlRequest,
  JoinBoardRequest,
  MyBoardsQuery,
  UpdateBoardRequest,
  UpdateBoardThumbnailRequest,
} from './dto/board.request';
import {
  BoardInvitesResponse,
  BoardParticipantsResponse,
  BoardSettingsResponse,
  BoardSnapshotResponse,
  BoardThumbnailUploadUrlResponse,
  JoinBoardResponse,
  MyBoardsResponse,
} from './dto/board.response';
import { JoinBoardGuard } from './join-board.guard';

@ApiTags('boards')
@ApiBearerAuth()
@ApiCookieAuth()
@ApiResponse({ status: 401, description: 'Unauthorized' })
@Controller('boards')
export class BoardController {
  constructor(private readonly boardService: BoardService) {}

  @ApiOperation({
    summary: '보드 생성',
    description:
      '입력값 없이 기본 제목("새 그리미티 보드 N", N은 내가 만든 보드 수 + 1)과 EDIT 링크 권한으로 생성하고, 로그인한 사용자를 소유자 및 EDIT 권한의 멤버로 등록합니다.',
  })
  @ApiResponse({ status: 201, type: IdResponse })
  @UseGuards(JwtGuard)
  @Post()
  async create(@CurrentUser() userId: string): Promise<IdResponse> {
    return await this.boardService.create(userId);
  }

  @ApiOperation({
    summary: '보드 입장',
    description:
      '로그인·비로그인 모두 호출할 수 있습니다. 소유자이거나 개별 초대로 권한을 받았거나 링크 권한이 EDIT이면 입장하고, 소켓 연결용 보드 토큰을 발급합니다. ' +
      '입장한 사람은 모두 보드 참여자로 기록됩니다. 링크로 입장한 사람은 권한 없이 기록되므로, 링크 권한을 NONE으로 바꾸면 더 이상 입장할 수 없습니다. ' +
      '비로그인 사용자는 형용사+동물 이름의 게스트로 입장하며, 이전 보드 토큰을 보내면 같은 게스트로 다시 입장합니다. ' +
      '로그인한 상태로 이전 게스트 토큰을 보내면 그 게스트를 계정에 연결합니다. ' +
      'Authorization 헤더를 보냈는데 유효하지 않으면 게스트로 바꾸지 않고 401을 반환합니다.',
  })
  @ApiResponse({ status: 200, type: JoinBoardResponse })
  @ApiResponse({
    status: 401,
    description:
      '헤더 토큰이 유효하지 않음, 또는 비로그인 사용자가 링크 권한 NONE 보드에 입장',
  })
  @ApiResponse({
    status: 403,
    description: '로그인 사용자가 초대받지 않았는데 링크 권한이 NONE',
  })
  @ApiResponse({ status: 404, description: '보드 없음' })
  @ApiResponse({ status: 409, description: '동시 참여 인원이 가득 참' })
  @HttpCode(200)
  @UseGuards(JoinBoardGuard)
  @Post(':id/join')
  async join(
    @CurrentUser() userId: string | null,
    @Param('id', new ParseUUIDPipe()) boardId: string,
    @Body() { boardToken }: JoinBoardRequest,
  ): Promise<JoinBoardResponse> {
    return await this.boardService.join(boardId, userId, boardToken);
  }

  @ApiOperation({
    summary: '보드 스냅샷',
    description:
      '지금 보이는 획을 seq 순서로 페이지 단위로 돌려줍니다. 입장 API가 발급한 보드 토큰으로 인증합니다. ' +
      '첫 페이지의 lastSeq 이후 변경은 소켓(board:changed, strokes:sync)으로 이어 받습니다.',
  })
  @ApiHeader({ name: 'x-board-token', required: true })
  @ApiResponse({ status: 200, type: BoardSnapshotResponse })
  @ApiResponse({ status: 401, description: '보드 토큰이 없거나 만료됨' })
  @ApiResponse({ status: 403, description: '접근 권한 없음' })
  @ApiResponse({ status: 404, description: '보드 없음' })
  @Header('Cache-Control', 'no-store')
  @Get(':id/snapshot')
  async snapshot(
    @Param('id', new ParseUUIDPipe()) boardId: string,
    @Headers('x-board-token') token: string | undefined,
    @Query() { cursor }: BoardSnapshotQuery,
  ): Promise<BoardSnapshotResponse> {
    return await this.boardService.getSnapshot(boardId, token, cursor ?? 0);
  }

  @ApiOperation({
    summary: '내 보드 목록',
    description:
      '내가 만들었거나 들어갔거나 초대받은 보드 중 지금 들어갈 수 있는 것을 최근에 들어간 순서로 돌려줍니다.',
  })
  @ApiResponse({ status: 200, type: MyBoardsResponse })
  @UseGuards(JwtGuard)
  @Get()
  async getMyBoards(
    @CurrentUser() userId: string,
    @Query() { cursor, size }: MyBoardsQuery,
  ): Promise<MyBoardsResponse> {
    return await this.boardService.getMyBoards(userId, cursor, size);
  }

  @ApiOperation({
    summary: '보드 설정 변경',
    description:
      '제목과 링크 권한을 바꿉니다. 소유자만 할 수 있습니다. 접속 중인 참여자에게 소켓 board:updated로 알리고, ' +
      '링크 권한을 NONE으로 바꾸면 소유자와 초대받은 사람이 아닌 참여자의 연결을 끊습니다.',
  })
  @ApiResponse({ status: 200, type: BoardSettingsResponse })
  @ApiResponse({ status: 403, description: '소유자가 아님' })
  @ApiResponse({ status: 404, description: '보드 없음' })
  @UseGuards(JwtGuard)
  @Patch(':id')
  async update(
    @CurrentUser() userId: string,
    @Param('id', new ParseUUIDPipe()) boardId: string,
    @Body() body: UpdateBoardRequest,
  ): Promise<BoardSettingsResponse> {
    return await this.boardService.update(boardId, userId, body);
  }

  @ApiOperation({
    summary: '보드 삭제',
    description:
      '소유자만 할 수 있습니다. 그림과 참여자 기록이 모두 지워지고 되돌릴 수 없습니다. 접속 중인 참여자의 연결을 끊습니다.',
  })
  @ApiResponse({ status: 204 })
  @ApiResponse({ status: 403, description: '소유자가 아님' })
  @ApiResponse({ status: 404, description: '보드 없음' })
  @HttpCode(204)
  @UseGuards(JwtGuard)
  @Delete(':id')
  async delete(
    @CurrentUser() userId: string,
    @Param('id', new ParseUUIDPipe()) boardId: string,
  ): Promise<void> {
    await this.boardService.delete(boardId, userId);
  }

  @ApiOperation({
    summary: '보드 참여자',
    description:
      '소유자와 획을 하나라도 그린 참여자입니다. 접속 여부는 소켓 접속자 목록과 합쳐 판단합니다. 입장 API가 발급한 보드 토큰으로 인증합니다.',
  })
  @ApiHeader({ name: 'x-board-token', required: true })
  @ApiResponse({ status: 200, type: BoardParticipantsResponse })
  @ApiResponse({ status: 401, description: '보드 토큰이 없거나 만료됨' })
  @ApiResponse({ status: 403, description: '접근 권한 없음' })
  @ApiResponse({ status: 404, description: '보드 없음' })
  @Header('Cache-Control', 'no-store')
  @Get(':id/participants')
  async participants(
    @Param('id', new ParseUUIDPipe()) boardId: string,
    @Headers('x-board-token') token: string | undefined,
  ): Promise<BoardParticipantsResponse> {
    return await this.boardService.getParticipants(boardId, token);
  }

  @ApiOperation({
    summary: '썸네일 업로드 URL 발급',
    description:
      '그림을 바꾼 참여자의 브라우저가 그림 범위를 webp로 그려 올립니다. 보드 토큰으로 인증합니다. 받은 uploadUrl로 PUT한 뒤 썸네일 저장 API를 부릅니다. ' +
      '보드당 2분에 한 번만 주소를 내주고, 그 사이에는 skipped와 retryAfterMs를 돌려줍니다. 보드를 떠날 때(leaving)는 제한이 없습니다.',
  })
  @ApiHeader({ name: 'x-board-token', required: true })
  @ApiResponse({ status: 200, type: BoardThumbnailUploadUrlResponse })
  @ApiResponse({ status: 401, description: '보드 토큰이 없거나 만료됨' })
  @ApiResponse({ status: 403, description: '접근 권한 없음' })
  @HttpCode(200)
  @Post(':id/thumbnail/upload-url')
  async thumbnailUploadUrl(
    @Param('id', new ParseUUIDPipe()) boardId: string,
    @Headers('x-board-token') token: string | undefined,
    @Body() body: BoardThumbnailUploadUrlRequest,
  ): Promise<BoardThumbnailUploadUrlResponse> {
    return await this.boardService.createThumbnailUploadUrl(
      boardId,
      token,
      body,
    );
  }

  @ApiOperation({
    summary: '썸네일 저장',
    description:
      '업로드한 썸네일을 보드에 연결합니다. seq가 지금 썸네일보다 오래됐으면 무시합니다(204). 보드 토큰으로 인증합니다.',
  })
  @ApiHeader({ name: 'x-board-token', required: true })
  @ApiResponse({ status: 204 })
  @ApiResponse({
    status: 400,
    description: '이 보드의 썸네일 이름이 아니거나 seq가 보드보다 앞섬',
  })
  @ApiResponse({ status: 401, description: '보드 토큰이 없거나 만료됨' })
  @ApiResponse({ status: 403, description: '접근 권한 없음' })
  @HttpCode(204)
  @Put(':id/thumbnail')
  async setThumbnail(
    @Param('id', new ParseUUIDPipe()) boardId: string,
    @Headers('x-board-token') token: string | undefined,
    @Body() body: UpdateBoardThumbnailRequest,
  ): Promise<void> {
    await this.boardService.setThumbnail(boardId, token, body);
  }

  @ApiOperation({ summary: '초대한 사용자 목록', description: '소유자만' })
  @ApiResponse({ status: 200, type: BoardInvitesResponse })
  @ApiResponse({ status: 403, description: '소유자가 아님' })
  @ApiResponse({ status: 404, description: '보드 없음' })
  @UseGuards(JwtGuard)
  @Get(':id/invites')
  async getInvites(
    @CurrentUser() userId: string,
    @Param('id', new ParseUUIDPipe()) boardId: string,
  ): Promise<BoardInvitesResponse> {
    return await this.boardService.getInvites(boardId, userId);
  }

  @ApiOperation({
    summary: '사용자 초대',
    description:
      '소유자만. 초대받은 사용자는 링크 권한이 NONE이어도 들어올 수 있습니다. 이미 초대했으면 그대로 둡니다. 알림은 보내지 않습니다.',
  })
  @ApiResponse({ status: 204 })
  @ApiResponse({ status: 400, description: '소유자 자신을 초대함' })
  @ApiResponse({ status: 403, description: '소유자가 아님' })
  @ApiResponse({ status: 404, description: '보드 또는 사용자 없음' })
  @HttpCode(204)
  @UseGuards(JwtGuard)
  @Put(':id/invites/:userId')
  async invite(
    @CurrentUser() userId: string,
    @Param('id', new ParseUUIDPipe()) boardId: string,
    @Param('userId', new ParseUUIDPipe()) targetUserId: string,
  ): Promise<void> {
    await this.boardService.invite(boardId, userId, targetUserId);
  }

  @ApiOperation({
    summary: '초대 취소',
    description:
      '소유자만. 그 사용자가 그린 그림은 남습니다. 링크 권한이 NONE이면 접속 중인 그 사용자의 연결을 끊습니다.',
  })
  @ApiResponse({ status: 204 })
  @ApiResponse({ status: 400, description: '소유자 자신' })
  @ApiResponse({ status: 403, description: '소유자가 아님' })
  @ApiResponse({ status: 404, description: '보드 없음' })
  @HttpCode(204)
  @UseGuards(JwtGuard)
  @Delete(':id/invites/:userId')
  async revokeInvite(
    @CurrentUser() userId: string,
    @Param('id', new ParseUUIDPipe()) boardId: string,
    @Param('userId', new ParseUUIDPipe()) targetUserId: string,
  ): Promise<void> {
    await this.boardService.revokeInvite(boardId, userId, targetUserId);
  }
}
