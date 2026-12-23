import { maskPhoneNumber } from 'src/shared/util/mask-phone-number';

describe('maskPhoneNumber', () => {
  it.each([
    ['01012345678', '010-12**-56**'],
    ['010-1234-5678', '010-12**-56**'],
    ['0111234567', '011-12*-45**'],
  ])('%s 를 %s 로 가린다', (phoneNumber, expected) => {
    expect(maskPhoneNumber(phoneNumber)).toBe(expected);
  });
});
