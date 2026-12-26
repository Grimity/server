import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { PortOneService } from 'src/infrastructure/portone/portone.service';
import { UserReader } from 'src/module/user/repository/user.reader';
import { UserWriter } from 'src/module/user/repository/user.writer';
import { UserService } from 'src/module/user/user.service';

const userId = '357c2503-30ea-4a48-95c0-2651428a37d3';
const identityVerificationId = 'fake-identity-verification-id';

const channelOfType = (type: string) => ({
  type,
  pgProvider: 'INICIS_UNIFIED',
  pgMerchantId: 'fake-merchant-id',
});

const liveChannel = { label: 'LIVE', channel: channelOfType('LIVE') };
const testChannel = { label: 'TEST', channel: channelOfType('TEST') };
const noChannel = { label: '없음', channel: undefined };
const unknownChannel = {
  label: '모르는 값',
  channel: channelOfType('UNKNOWN_TYPE'),
};

const strictEnvironments = [
  { environment: 'production', nodeEnv: 'production' },
  { environment: '빈 문자열', nodeEnv: '' },
  { environment: '설정 없음', nodeEnv: undefined },
  { environment: 'staging', nodeEnv: 'staging' },
  { environment: 'Development', nodeEnv: 'Development' },
];

const lenientEnvironments = [
  { environment: 'development', nodeEnv: 'development' },
  { environment: 'test', nodeEnv: 'test' },
];

const combine = <A extends object, B extends object>(rows: A[], columns: B[]) =>
  rows.flatMap((row) => columns.map((column) => ({ ...row, ...column })));

describe('본인 인증 저장의 채널 확인', () => {
  const originalNodeEnv = process.env.NODE_ENV;
  const upsertIdentityVerification = jest.fn();
  let fetchSpy: jest.SpyInstance;

  beforeEach(() => {
    upsertIdentityVerification.mockReset();
    upsertIdentityVerification.mockResolvedValue({ conflict: null });
    fetchSpy = jest.spyOn(global, 'fetch');
  });

  afterEach(() => {
    fetchSpy.mockRestore();
    if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = originalNodeEnv;
  });

  const verifyIdentity = async (
    nodeEnv: string | undefined,
    channel: ReturnType<typeof channelOfType> | undefined,
  ) => {
    fetchSpy.mockResolvedValue(
      new Response(
        JSON.stringify({
          status: 'VERIFIED',
          id: identityVerificationId,
          channel,
          verifiedCustomer: {
            name: '가짜이름',
            phoneNumber: '01000000000',
            birthDate: '2000-01-01',
            ci: 'fake-ci',
          },
          pgTxId: 'fake-pg-tx-id',
        }),
        { status: 200 },
      ),
    );
    if (nodeEnv === undefined) delete process.env.NODE_ENV;

    const module = await Test.createTestingModule({
      providers: [UserService, PortOneService],
    })
      .useMocker((token) => {
        if (token === ConfigService) {
          return new ConfigService({
            NODE_ENV: nodeEnv,
            PORTONE_API_SECRET: 'fake-secret',
          });
        }
        if (token === UserReader) {
          return {
            findIdentityVerificationByUserId: jest.fn().mockResolvedValue(null),
          };
        }
        if (token === UserWriter) return { upsertIdentityVerification };
        return {};
      })
      .compile();

    return module
      .get(UserService)
      .verifyIdentity(userId, identityVerificationId);
  };

  it.each(
    combine(strictEnvironments, [testChannel, noChannel, unknownChannel]),
  )(
    'NODE_ENV $environment, 채널 $label: 422 NOT_VERIFIED이고 저장하지 않는다',
    async ({ nodeEnv, channel }) => {
      await expect(verifyIdentity(nodeEnv, channel)).rejects.toMatchObject({
        status: 422,
        response: { errorCode: 'NOT_VERIFIED' },
      });

      expect(upsertIdentityVerification).not.toHaveBeenCalled();
    },
  );

  it.each([
    ...combine(strictEnvironments, [liveChannel]),
    ...combine(lenientEnvironments, [testChannel, noChannel, liveChannel]),
  ])(
    'NODE_ENV $environment, 채널 $label: 인증을 저장한다',
    async ({ nodeEnv, channel }) => {
      await verifyIdentity(nodeEnv, channel);

      expect(upsertIdentityVerification).toHaveBeenCalledWith(
        userId,
        expect.objectContaining({ identityVerificationId, ci: 'fake-ci' }),
      );
    },
  );
});
