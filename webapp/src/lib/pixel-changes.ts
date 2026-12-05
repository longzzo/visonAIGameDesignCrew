export function borderCounts() {
  return { clear: 0, partial: 0, opaque: 0 };
}
export function countBorder(count: ReturnType<typeof borderCounts>, rgba: Uint8ClampedArray, width: number, height: number, top: number) {
  const add = (pixel: number) => {
    const alpha = rgba[pixel * 4 + 3];
    count[alpha === 0 ? "clear" : alpha === 255 ? "opaque" : "partial"]++;
  };
  for (let i = 0; i < rgba.length / 4; i += width) {
    const y = top + i / width;
    if (y === 0 || y === height - 1) {
      for (let x = 0; x < width; x++) add(i + x);
    } else {
      add(i);
      if (width > 1) add(i + width - 1);
    }
  }
}

export function measurePixelChanges(before: HTMLImageElement, after: HTMLImageElement, region?: { x: number; y: number; width: number; height: number }, outside = false) {
  const width = before.naturalWidth, height = before.naturalHeight;
  if (!width || !height || width !== after.naturalWidth || height !== after.naturalHeight)
    throw new Error("두 시안의 로딩 상태와 픽셀 크기를 확인하세요.");
  const full = { x: 0, y: 0, width, height };
  const selected = region ?? full;
  if (![selected.x, selected.y, selected.width, selected.height].every(Number.isSafeInteger) || selected.x < 0 || selected.y < 0 ||
    selected.width < 1 || selected.height < 1 || selected.x + selected.width > width || selected.y + selected.height > height)
    throw new Error("보호 영역이 이미지 범위를 벗어났습니다.");
  const area = outside ? full : selected;
  const canvas = document.createElement("canvas");
  canvas.width = area.width;
  canvas.height = Math.min(64, area.height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("픽셀을 읽을 수 없습니다.");
  let count = 0, left = width, top = height, right = -1, bottom = -1;
  let first = "";
  const border = region ? null : [borderCounts(), borderCounts()];
  for (let y = area.y; y < area.y + area.height; y += canvas.height) {
    const rows = Math.min(canvas.height, area.y + area.height - y);
    const read = (image: HTMLImageElement) => {
      ctx.clearRect(0, 0, area.width, rows);
      ctx.drawImage(image, area.x, y, area.width, rows, 0, 0, area.width, rows);
      return ctx.getImageData(0, 0, area.width, rows).data;
    };
    const a = read(before), b = read(after);
    if (border) {
      countBorder(border[0], a, width, height, y);
      countBorder(border[1], b, width, height, y);
    }
    const original = new Uint32Array(a.buffer), revised = new Uint32Array(b.buffer);
    for (let index = 0; index < original.length; index++) {
      if (original[index] === revised[index]) continue;
      const x = area.x + index % area.width, row = y + Math.floor(index / area.width);
      if (outside && x >= selected.x && x < selected.x + selected.width && row >= selected.y && row < selected.y + selected.height) continue;
      if (count === 0) {
        const rgba = (data: Uint8ClampedArray) => data.slice(index * 4, index * 4 + 4).join(", ");
        first = `첫 변경 좌표 (${x}, ${row}) · RGBA (${rgba(a)}) → (${rgba(b)})`;
      }
      count++;
      left = Math.min(left, x); right = Math.max(right, x);
      top = Math.min(top, row); bottom = Math.max(bottom, row);
    }
  }
  return { border, region, outside, count, left, top, width: count ? right - left + 1 : 0, height: count ? bottom - top + 1 : 0, first, imageWidth: width, imageHeight: height };
}
