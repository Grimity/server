import { ApiProperty } from '@nestjs/swagger';

export const FeedErrorCode = {
  ADULT_VERIFICATION_REQUIRED: 'ADULT_VERIFICATION_REQUIRED',
} as const;

export class FeedAdultOnly403Response {
  @ApiProperty({ enum: [403] })
  status: 403;

  @ApiProperty({ enum: [FeedErrorCode.ADULT_VERIFICATION_REQUIRED] })
  errorCode: typeof FeedErrorCode.ADULT_VERIFICATION_REQUIRED;
}
