import { getImageUrl } from './get-image-url';

// 앱이 파일명의 크기로 그림 높이를 계산하므로 다른 그림처럼 `너비x높이`가 있어야 한다.
export function getAdultOnlyImageUrl() {
  return getImageUrl('v2/static/adult-only_1200x1200.png');
}
