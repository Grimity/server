import { ApiProperty } from '@nestjs/swagger';
import {
  UserBaseResponse,
  UserBaseWithBlockedResponse,
} from '../../user/dto/user.base.response';
import { CursorResponse } from '../../../shared/response/cursor.response';
import { FeedCommentWithWriterResponse } from '../../feed-comment/dto/feed-comment.response';
import { FeedBaseResponse, FeedResponse } from './feed.base.response';
import { AlbumBaseResponse } from '../../album/dto/album.base.response';

export class SearchedFeedResponse extends FeedResponse {
  @ApiProperty({ type: UserBaseResponse })
  author: UserBaseResponse;

  @ApiProperty()
  commentCount: number;

  @ApiProperty()
  isLike: boolean;

  @ApiProperty()
  tags: string[];
}

export class SearchedFeedsResponse extends CursorResponse {
  @ApiProperty({ type: SearchedFeedResponse, isArray: true })
  feeds: SearchedFeedResponse[];
}

export class LatestFeedResponse extends FeedBaseResponse {
  @ApiProperty({ type: UserBaseResponse })
  author: UserBaseResponse;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  isLike: boolean;
}

export class LatestFeedsResponse extends CursorResponse {
  @ApiProperty({ type: LatestFeedResponse, isArray: true })
  feeds: LatestFeedResponse[];
}

export class FollowingFeedResponse extends FeedResponse {
  @ApiProperty()
  commentCount: number;

  @ApiProperty()
  isLike: boolean;

  @ApiProperty()
  isSave: boolean;

  @ApiProperty({ type: FeedCommentWithWriterResponse, nullable: true })
  comment: FeedCommentWithWriterResponse | null;

  @ApiProperty({ type: UserBaseResponse })
  author: UserBaseResponse;
}

export class FollowingFeedsResponse extends CursorResponse {
  @ApiProperty({ type: FollowingFeedResponse, isArray: true })
  feeds: FollowingFeedResponse[];
}

export class FeedDetailResponse extends FeedResponse {
  @ApiProperty({ description: '공개 여부. 비공개는 작성자 본인에게만 조회됨' })
  isPublic: boolean;

  @ApiProperty()
  isLike: boolean;

  @ApiProperty()
  isSave: boolean;

  @ApiProperty()
  commentCount: number;

  @ApiProperty({ type: AlbumBaseResponse, nullable: true })
  album: AlbumBaseResponse | null;

  @ApiProperty({ type: UserBaseWithBlockedResponse })
  author: UserBaseWithBlockedResponse;
}

export class FeedMetaResponse extends FeedBaseResponse {
  @ApiProperty({
    description: '공개 여부. false면 제목 등 내용은 가려서 내려감',
  })
  isPublic: boolean;

  @ApiProperty()
  content: string;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  tags: string[];
}

class MyLikeFeedResponse extends FeedBaseResponse {
  @ApiProperty({ type: 'string', isArray: true, example: ['feed/UUID.webp'] })
  cards: string[];

  @ApiProperty()
  commentCount: number;

  @ApiProperty({ description: '내가 좋아요/저장 한 시간' })
  createdAt: Date;

  @ApiProperty({ type: UserBaseResponse })
  author: UserBaseResponse;
}

export class MyLikeFeedsResponse extends CursorResponse {
  @ApiProperty({ type: MyLikeFeedResponse, isArray: true })
  feeds: MyLikeFeedResponse[];
}

export class UserFeedResponse extends FeedBaseResponse {
  @ApiProperty({ description: '공개 여부. 비공개는 작성자 본인에게만 조회됨' })
  isPublic: boolean;

  @ApiProperty({ type: 'string', isArray: true, example: ['feed/UUID.webp'] })
  cards: string[];

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  commentCount: number;

  @ApiProperty()
  isLike: boolean;
}

export class UserFeedsResponse extends CursorResponse {
  @ApiProperty({ type: UserFeedResponse, isArray: true })
  feeds: UserFeedResponse[];
}

export class FeedRankingResponse extends FeedBaseResponse {
  @ApiProperty()
  isLike: boolean;

  @ApiProperty({ type: UserBaseResponse })
  author: UserBaseResponse;
}

export class FeedRankingsResponse {
  @ApiProperty({ type: [FeedRankingResponse] })
  feeds: FeedRankingResponse[];
}

export class PopularTagResponse {
  @ApiProperty()
  tagName: string;

  @ApiProperty({ example: 'v2/feed/UUID.jpg' })
  thumbnail: string;
}
