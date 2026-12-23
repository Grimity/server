import { ApiProperty } from '@nestjs/swagger';
import { socialProviders } from '../../../common/constants/social-provider.constant';
import { CursorResponse } from '../../../shared/response/cursor.response';
import { ConflictResponse } from '../../../shared/response/conflict.response';
import { AlbumBaseResponse } from '../../album/dto/album.base.response';
import { CommissionNoticeBaseResponse } from '../../commission-notice/dto/commission-notice.base.response';
import {
  UserBaseResponse,
  UserBaseWithBlockedResponse,
} from './user.base.response';

export class LinkResponse {
  @ApiProperty({ example: '인스타그램' })
  linkName: string;

  @ApiProperty({ example: 'https://www.instagram.com/username' })
  link: string;
}

export class SubscriptionResponse {
  @ApiProperty({
    enum: [
      'FOLLOW',
      'FEED_LIKE',
      'FEED_COMMENT',
      'FEED_REPLY',
      'POST_COMMENT',
      'POST_REPLY',
    ],
    isArray: true,
  })
  subscription: string[];
}

export class MyProfileResponse extends UserBaseResponse {
  @ApiProperty({ enum: socialProviders, enumName: 'SocialProvider' })
  provider: string;

  @ApiProperty()
  email: string;

  @ApiProperty({
    example: 'background/{UUID}.jpg',
    nullable: true,
    type: 'string',
  })
  backgroundImage: string | null;

  @ApiProperty({ description: 'not null인데 공백 허용' })
  description: string;

  @ApiProperty({ type: LinkResponse, isArray: true })
  links: LinkResponse[];

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  hasNotification: boolean;

  @ApiProperty()
  hasUnreadChatMessage: boolean;

  @ApiProperty()
  followerCount: number;

  @ApiProperty()
  followingCount: number;

  @ApiProperty()
  isVerified: boolean;

  @ApiProperty({
    description: '본인인증한 생년월일 기준 성인(연 19세 이상) 여부',
  })
  isAdult: boolean;
}

export class FollowUserResponse extends UserBaseResponse {
  @ApiProperty({ description: 'not null인데 공백은 허용' })
  description: string;
}

export class FollowerUserResponse extends FollowUserResponse {
  @ApiProperty({ description: '내가 이 팔로워를 맞팔로우 중인지' })
  isFollowing: boolean;
}

export class MyFollowersResponse extends CursorResponse {
  @ApiProperty({ type: FollowerUserResponse, isArray: true })
  followers: FollowerUserResponse[];
}

export class MyFollowingsResponse extends CursorResponse {
  @ApiProperty({ type: FollowUserResponse, isArray: true })
  followings: FollowUserResponse[];
}

export class MyBlockingsResponse {
  @ApiProperty({ type: UserBaseResponse, isArray: true })
  users: UserBaseResponse[];
}

export class SearchedUserResponse extends UserBaseResponse {
  @ApiProperty({ description: 'not null인데 공백은 허용' })
  description: string;

  @ApiProperty({
    example: 'background/{UUID}.jpg',
    nullable: true,
    type: 'string',
  })
  backgroundImage: string | null;

  @ApiProperty()
  isFollowing: boolean;

  @ApiProperty()
  followerCount: number;

  @ApiProperty()
  isBlocking: boolean;

  @ApiProperty()
  isBlocked: boolean;
}

export class SearchedUsersResponse extends CursorResponse {
  @ApiProperty({ type: SearchedUserResponse, isArray: true })
  users: SearchedUserResponse[];
}

export class PopularUserResponse extends UserBaseResponse {
  @ApiProperty({ description: 'not null인데 공백은 허용' })
  description: string;

  @ApiProperty()
  followerCount: number;

  @ApiProperty()
  isFollowing: boolean;

  @ApiProperty({ type: 'string', isArray: true, example: ['feed/{UUID}.jpg'] })
  thumbnails: string[];

  @ApiProperty()
  isBlocking: boolean;

  @ApiProperty()
  isBlocked: boolean;
}

export class AlbumWithCountResponse extends AlbumBaseResponse {
  @ApiProperty()
  feedCount: number;
}

export class UserProfileResponse extends UserBaseWithBlockedResponse {
  @ApiProperty({ description: 'not null인데 공백은 허용' })
  description: string;

  @ApiProperty({
    example: 'background/{UUID}.jpg',
    nullable: true,
    type: 'string',
  })
  backgroundImage: string | null;

  @ApiProperty({ type: LinkResponse, isArray: true })
  links: LinkResponse[];

  @ApiProperty()
  followerCount: number;

  @ApiProperty()
  followingCount: number;

  @ApiProperty()
  feedCount: number;

  @ApiProperty()
  postCount: number;

  @ApiProperty()
  isFollowing: boolean;

  @ApiProperty()
  isBlocking: boolean;

  @ApiProperty()
  @ApiProperty({ type: AlbumWithCountResponse, isArray: true })
  albums: AlbumWithCountResponse[];
}

export class UserMetaResponse extends UserBaseResponse {
  @ApiProperty({ description: 'not null인데 공백은 허용' })
  description: string;
}

export class FeedLikedUserResponse extends UserBaseResponse {
  @ApiProperty({ description: 'not null인데 공백은 허용' })
  description: string;
}

export class UpdateProfileConflictResponse extends ConflictResponse {
  @ApiProperty({ enum: ['NAME', 'URL'] })
  message: 'NAME' | 'URL';
}

export class CommissionNoticeResponse {
  @ApiProperty({
    type: CommissionNoticeBaseResponse,
    nullable: true,
    description: '공지가 없으면 null',
  })
  notice: CommissionNoticeBaseResponse | null;
}

export class MyIdentityVerificationResponse {
  @ApiProperty()
  isVerified: boolean;

  @ApiProperty({
    description: '본인인증한 생년월일 기준 성인(연 19세 이상) 여부',
  })
  isAdult: boolean;

  @ApiProperty({ nullable: true, type: 'string' })
  name: string | null;

  @ApiProperty({
    nullable: true,
    type: 'string',
    example: '2000-01-14',
    description: 'YYYY-MM-DD 형식, 미인증 시 null',
  })
  birthDate: string | null;

  @ApiProperty({
    nullable: true,
    type: 'string',
    example: '010-12**-56**',
    description: '일부를 가린 휴대폰 번호, 미인증 시 null',
  })
  phoneNumber: string | null;

  @ApiProperty({
    nullable: true,
    type: 'string',
    format: 'date-time',
    description: '마지막 인증 시각, 미인증 시 null',
  })
  verifiedAt: Date | null;
}
