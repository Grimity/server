import { isAdultByBirthDate } from 'src/shared/util/is-adult';

describe('isAdultByBirthDate', () => {
  it('만 19세가 되는 해의 1월 1일(KST)부터 성인이다', () => {
    const birthDate = new Date('2007-12-31');

    expect(
      isAdultByBirthDate(birthDate, new Date('2025-12-31T14:59:59Z')),
    ).toBe(false);
    expect(
      isAdultByBirthDate(birthDate, new Date('2025-12-31T15:00:00Z')),
    ).toBe(true);
  });

  it('연 나이가 18세면 생일이 지났어도 성인이 아니다', () => {
    expect(
      isAdultByBirthDate(new Date('2008-01-01'), new Date('2026-12-23')),
    ).toBe(false);
  });
});
