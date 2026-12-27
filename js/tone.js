// 어두운 테마에서 눈이 부시지 않게, 흰 바탕의 이미지(표, 그래프, 도식, 글자 쪽)와 사진을 나눈다.
// 여기서는 data-tone만 붙이고, 어떻게 보일지는 테마에 따라 CSS가 정한다. 저장하는 파일은 바뀌지 않는다.
const SIZE = 64;
const probe = document.createElement('canvas');
probe.width = probe.height = SIZE;
const ctx = probe.getContext('2d', { willReadFrequently: true });

export function tone(source, target = source) {
  try {
    ctx.clearRect(0, 0, SIZE, SIZE);
    ctx.drawImage(source, 0, 0, SIZE, SIZE);
    const { data } = ctx.getImageData(0, 0, SIZE, SIZE);
    let pale = 0, mid = 0;
    for (let i = 0; i < data.length; i += 4) {
      // 투명한 바탕은 흰 종이에 그린 것으로 본다.
      const r = data[i], g = data[i + 1], b = data[i + 2];
      const low = Math.min(r, g, b), high = Math.max(r, g, b);
      // 흰색과 옅은 색(표의 바탕 등), 그리고 사진에 많은 어두운 중간색을 센다.
      if (data[i + 3] < 16 || low > 215 || (low > 170 && high - low < 60)) pale++;
      else if (high <= 170 && high > 50) mid++;
    }
    const all = SIZE * SIZE;
    target.dataset.tone = pale > all / 2 && mid < all / 4 ? 'light' : 'photo';
  } catch (e) {
    console.error(e); // 재지 못하면 그대로 둔다.
  }
}
