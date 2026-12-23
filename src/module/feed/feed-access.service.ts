import { HttpException, Injectable } from '@nestjs/common';
import { CustomException } from 'src/core/exception';
import { getAdultOnlyImageUrl } from 'src/shared/util/get-adult-only-image-url';
import { UserReader } from '../user/repository/user.reader';
import { FeedErrorCode } from './dto/feed.error';
import { FeedReader } from './repository/feed.reader';

@Injectable()
export class FeedAccessService {
  constructor(
    private readonly feedReader: FeedReader,
    private readonly userReader: UserReader,
  ) {}

  async getAccess(viewerId: string | null, feedId: string) {
    const feed = await this.feedReader.findAccessInfo(feedId);
    if (feed === null) return 'NOT_FOUND';
    if (feed.authorId === viewerId) return 'ALLOWED';
    if (!feed.isPublic) return 'NOT_FOUND';
    if (feed.isAdult && !(await this.userReader.isAdult(viewerId))) {
      return 'ADULT_ONLY';
    }
    return 'ALLOWED';
  }

  async assertAccessible(viewerId: string | null, feedId: string) {
    const access = await this.getAccess(viewerId, feedId);
    if (access === 'NOT_FOUND') throw new HttpException('FEED', 404);
    if (access === 'ADULT_ONLY') this.throwAdultVerificationRequired();
  }

  async assertCanMarkAdult(userId: string, isAdult: boolean | undefined) {
    if (!isAdult) return;
    if (!(await this.userReader.isAdult(userId))) {
      this.throwAdultVerificationRequired();
    }
  }

  async restrictAdultFeeds<T extends RestrictableFeed>(
    viewerId: string | null,
    feeds: T[],
    getAuthorId: (feed: T) => string,
  ) {
    const needsAdult = (feed: T) =>
      feed.isAdult && getAuthorId(feed) !== viewerId;

    const canViewAdult =
      !feeds.some(needsAdult) || (await this.userReader.isAdult(viewerId));

    return feeds.map((feed) =>
      needsAdult(feed) && !canViewAdult
        ? { ...feed, ...this.hideContents(feed), isRestricted: true }
        : { ...feed, isRestricted: false },
    );
  }

  hideContents(feed: Partial<RestrictableFeed>) {
    const thumbnail = getAdultOnlyImageUrl();
    return {
      thumbnail,
      ...(feed.cards !== undefined && { cards: [thumbnail] }),
      ...(feed.content !== undefined && { content: '' }),
      ...(feed.tags !== undefined && { tags: [] as string[] }),
      ...(feed.comment !== undefined && { comment: null }),
    };
  }

  private throwAdultVerificationRequired(): never {
    throw new CustomException(403, {
      errorCode: FeedErrorCode.ADULT_VERIFICATION_REQUIRED,
    });
  }
}

type RestrictableFeed = {
  isAdult: boolean;
  thumbnail: string;
  cards?: string[];
  content?: string;
  tags?: string[];
  comment?: unknown;
};
