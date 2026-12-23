import { Injectable, HttpException } from '@nestjs/common';
import { FeedWriter } from './repository/feed.writer';
import { FeedReader } from './repository/feed.reader';
import { RedisService } from 'src/database/redis/redis.service';
import { getImageUrl } from 'src/shared/util/get-image-url';
import { TypedEventEmitter } from 'src/infrastructure/event/typed-event-emitter';
import { Transactional } from '@nestjs-cls/transactional';
import { UserReader } from '../user/repository/user.reader';
import { FeedAccessService } from './feed-access.service';

@Injectable()
export class FeedService {
  constructor(
    private feedWriter: FeedWriter,
    private feedReader: FeedReader,
    private redisService: RedisService,
    private eventEmitter: TypedEventEmitter,
    private userReader: UserReader,
    private feedAccessService: FeedAccessService,
  ) {}

  async create(userId: string, createFeedInput: CreateFeedInput) {
    await this.feedAccessService.assertCanMarkAdult(
      userId,
      createFeedInput.isAdult,
    );

    const trimmedSet = new Set(
      createFeedInput.tags.map((tag) =>
        tag.replaceAll(' ', '').replaceAll('#', ''),
      ),
    );

    const { id } = await this.feedWriter.create(userId, {
      ...createFeedInput,
      tags: [...trimmedSet],
    });

    return { id };
  }

  async getFeed(userId: string | null, feedId: string) {
    const feed = await this.feedReader.getFeed(userId, feedId);
    if (!feed || (!feed.isPublic && feed.author.id !== userId)) {
      throw new HttpException('FEED', 404);
    }

    const [visibleFeed] = await this.feedAccessService.restrictAdultFeeds(
      userId,
      [
        {
          ...feed,
          thumbnail: getImageUrl(feed.thumbnail),
          cards: feed.cards.map((card) => getImageUrl(card)),
          author: {
            ...feed.author,
            image: getImageUrl(feed.author.image),
          },
        },
      ],
      (feed) => feed.author.id,
    );
    return visibleFeed;
  }

  async like(userId: string, feedId: string) {
    const [likeExists] = await Promise.all([
      this.feedReader.existsLike(userId, feedId),
      this.feedAccessService.assertAccessible(userId, feedId),
    ]);

    if (likeExists) return;

    const feed = await this.likeTransaction(userId, feedId);
    if (feed === null) return;

    if ([1, 5, 10, 20, 50, 100].includes(feed.likeCount)) {
      this.eventEmitter.emit('notification:FEED_LIKE', {
        feedId,
        likeCount: feed.likeCount,
      });
    }

    return;
  }

  @Transactional()
  async likeTransaction(userId: string, feedId: string) {
    const [_, feed] = await Promise.all([
      this.feedWriter.createLike(userId, feedId),
      this.feedWriter.increaseLikeCount(feedId),
    ]);
    return feed;
  }

  async unlike(userId: string, feedId: string) {
    const [feedExists, likeExists] = await Promise.all([
      this.feedReader.exists(feedId),
      this.feedReader.existsLike(userId, feedId),
    ]);

    if (!feedExists) throw new HttpException('FEED', 404);
    if (!likeExists) return;

    const feed = await this.unlikeTransaction(userId, feedId);
    if (feed === null) return;

    return;
  }

  @Transactional()
  async unlikeTransaction(userId: string, feedId: string) {
    const [_, feed] = await Promise.all([
      this.feedWriter.deleteLike(userId, feedId),
      this.feedWriter.decreaseLikeCount(feedId),
    ]);
    return feed;
  }

  async view(feedId: string) {
    await this.feedWriter.increaseViewCount(feedId);

    return;
  }

  async deleteOne(userId: string, feedId: string) {
    const exists = await this.feedReader.exists(feedId);
    if (!exists) throw new HttpException('FEED', 404);

    const feed = await this.feedWriter.deleteOne(userId, feedId);

    return;
  }

  async update(
    userId: string,
    updateFeedInput: CreateFeedInput & { feedId: string },
  ) {
    const exists = await this.feedReader.exists(updateFeedInput.feedId);
    if (!exists) throw new HttpException('FEED', 404);

    await this.feedAccessService.assertCanMarkAdult(
      userId,
      updateFeedInput.isAdult,
    );

    const trimmedSet = new Set(
      updateFeedInput.tags.map((tag) =>
        tag.replaceAll(' ', '').replaceAll('#', ''),
      ),
    );

    await this.updateTransaction(userId, {
      ...updateFeedInput,
      tags: [...trimmedSet],
    });

    if (updateFeedInput.isPublic === false || updateFeedInput.isAdult) {
      await this.redisService.delete('popularTags');
    }

    return;
  }

  @Transactional()
  async updateTransaction(
    userId: string,
    updateFeedInput: CreateFeedInput & { feedId: string },
  ) {
    await this.feedWriter.deleteTags(updateFeedInput.feedId);
    await Promise.all([
      this.feedWriter.createTags(updateFeedInput.feedId, updateFeedInput.tags),
      this.feedWriter.updateOne(userId, updateFeedInput),
    ]);
  }

  async getLatestFeeds(userId: string | null, { cursor, size }: GetFeedsInput) {
    let blockingIds: string[] = [];
    if (userId !== null) {
      blockingIds = await this.userReader.findMyBlockingIds(userId);
    }
    const result = await this.feedReader.findManyLatestWithCursor({
      userId,
      cursor,
      size,
      blockingIds,
    });

    return {
      nextCursor: result.nextCursor,
      feeds: await this.feedAccessService.restrictAdultFeeds(
        userId,
        result.feeds.map((feed) => ({
          ...feed,
          thumbnail: getImageUrl(feed.thumbnail),
          author: {
            ...feed.author,
            image: getImageUrl(feed.author.image),
          },
        })),
        (feed) => feed.author.id,
      ),
    };
  }

  async getFollowingFeeds(
    userId: string,
    {
      size,
      cursor,
    }: {
      size: number;
      cursor: string | null;
    },
  ) {
    const result = await this.feedReader.findFollowingFeedsWithCursor({
      userId,
      cursor,
      size,
    });

    return {
      nextCursor: result.nextCursor,
      feeds: await this.feedAccessService.restrictAdultFeeds(
        userId,
        result.feeds.map((feed) => ({
          ...feed,
          thumbnail: getImageUrl(feed.thumbnail),
          cards: feed.cards.map((card) => getImageUrl(card)),
          author: {
            ...feed.author,
            image: getImageUrl(feed.author.image),
          },
          comment: feed.comment
            ? {
                ...feed.comment,
                writer: {
                  ...feed.comment.writer,
                  image: getImageUrl(feed.comment.writer.image),
                },
              }
            : null,
        })),
        (feed) => feed.author.id,
      ),
    };
  }

  async save(userId: string, feedId: string) {
    await this.feedAccessService.assertAccessible(userId, feedId);

    await this.feedWriter.createSave(userId, feedId);
    return;
  }

  async unsave(userId: string, feedId: string) {
    await this.feedWriter.deleteSave(userId, feedId);
    return;
  }

  async search(input: SearchInput) {
    const result = await this.feedReader.searchFeedsWithCursor(input);

    return {
      totalCount: result.feeds.length,
      nextCursor: result.nextCursor,
      feeds: await this.feedAccessService.restrictAdultFeeds(
        input.userId ?? null,
        result.feeds.map((feed) => ({
          ...feed,
          thumbnail: getImageUrl(feed.thumbnail),
          cards: feed.cards.map((card) => getImageUrl(card)),
          author: {
            ...feed.author,
            image: getImageUrl(feed.author.image),
          },
        })),
        (feed) => feed.author.id,
      ),
    };
  }

  async getLikes(userId: string, feedId: string) {
    const access = await this.feedAccessService.getAccess(userId, feedId);
    if (access !== 'ALLOWED') return [];

    const users = await this.feedReader.findLikesById(feedId);
    return users.map((user) => ({
      ...user,
      image: getImageUrl(user.image),
    }));
  }

  async getMeta(id: string) {
    const feed = await this.feedReader.findMeta(id);
    if (!feed) throw new HttpException('FEED', 404);

    if (!feed.isPublic) {
      return {
        ...feed,
        ...this.feedAccessService.hideContents(feed),
        title: '비공개 그림',
        likeCount: 0,
        viewCount: 0,
        isAdult: false,
        isRestricted: false,
      };
    }

    return {
      ...feed,
      thumbnail: getImageUrl(feed.thumbnail),
      ...(feed.isAdult && this.feedAccessService.hideContents(feed)),
      isRestricted: feed.isAdult,
    };
  }

  async deleteMany(userId: string, ids: string[]) {
    const count = await this.feedWriter.deleteMany(userId, ids);

    return;
  }

  async getRankingsByDateRange({
    userId,
    startDate,
    endDate,
  }: {
    userId: string | null;
    startDate: string;
    endDate: string;
  }) {
    let ids = (await this.redisService.getArray(
      `${startDate}-${endDate}-feed-rankings`,
    )) as string[] | null;

    if (ids === null) {
      ids = await this.feedReader.findIdsByDateRange({
        startDate,
        endDate,
      });
      await this.redisService.cacheArray(
        `${startDate}-${endDate}-feed-rankings`,
        ids,
        60 * 30,
      );
    }

    const feeds = await this.feedReader.findManyByIdsOrderByLikeCount(
      userId,
      ids,
    );

    return {
      feeds: await this.feedAccessService.restrictAdultFeeds(
        userId,
        feeds.map((feed) => ({
          ...feed,
          thumbnail: getImageUrl(feed.thumbnail),
          author: {
            ...feed.author,
            image: getImageUrl(feed.author.image),
          },
        })),
        (feed) => feed.author.id,
      ),
    };
  }

  async getRankingsByMonth(userId: string | null, date: string) {
    const [year, month] = date.split('-');

    let ids = (await this.redisService.getArray(`${date}-feed-rankings`)) as
      | string[]
      | null;

    if (ids === null) {
      ids = await this.feedReader.findRankingIdsByMonth({
        year: Number(year),
        month: Number(month),
      });
      await this.redisService.cacheArray(`${date}-feed-rankings`, ids, 60 * 30);
    }

    const feeds = await this.feedReader.findManyByIdsOrderByLikeCount(
      userId,
      ids,
    );

    return {
      feeds: await this.feedAccessService.restrictAdultFeeds(
        userId,
        feeds.map((feed) => ({
          ...feed,
          thumbnail: getImageUrl(feed.thumbnail),
          author: {
            ...feed.author,
            image: getImageUrl(feed.author.image),
          },
        })),
        (feed) => feed.author.id,
      ),
    };
  }

  async findPopularTags() {
    let tags = (await this.redisService.getArray('popularTags')) as
      | tagWithThumbnail[]
      | null;

    if (tags === null) {
      tags = await this.feedReader.findPopularTagsByDateRange(
        new Date(Date.now() - 1000 * 60 * 60 * 24 * 7),
        new Date(),
      );
      await this.redisService.cacheArray('popularTags', tags, 60 * 30);
    }

    return tags.map((tag) => ({
      tagName: tag.tagName,
      thumbnail: getImageUrl(tag.thumbnail),
    }));
  }
}

export type GetPopularFeedsInput = {
  userId: string | null;
  size: number;
  cursor: string | null;
};
export type CreateFeedInput = {
  title: string;
  cards: string[];
  content: string;
  tags: string[];
  thumbnail: string;
  albumId: string | null;
  isPublic?: boolean;
  isAdult?: boolean;
};

export type GetFeedsInput = {
  cursor: string | null;
  size: number;
};

export type SearchInput = {
  userId?: string;
  keyword: string;
  cursor: string | null;
  size: number;
  sort: 'latest' | 'popular';
};

type tagWithThumbnail = {
  tagName: string;
  thumbnail: string;
};
