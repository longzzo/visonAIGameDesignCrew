/** 첫 행과 마지막 행을 유지하고 각 구간의 최솟값·최댓값을 원래 순서대로 그린다. */
export function chartSamples<T extends { y: number }>(points: T[], editedPoint?: T): T[] {
  const limit = 400;
  if (points.length <= limit) return points;
  const buckets = (limit - 2) / 2;
  const interior = points.length - 2;
  const result = [points[0]];
  for (let bucket = 0; bucket < buckets; bucket++) {
    const start = 1 + Math.floor(bucket * interior / buckets);
    const end = 1 + Math.floor((bucket + 1) * interior / buckets);
    let min = start, max = start;
    for (let i = start + 1; i < end; i++) {
      if (points[i].y < points[min].y) min = i;
      if (points[i].y > points[max].y) max = i;
    }
    const selected = [min, max];
    if (editedPoint) {
      for (let i = start; i < end; i++) {
        if (points[i] === editedPoint) { selected.push(i); break; }
      }
    }
    for (const i of [...new Set(selected)].sort((a, b) => a - b)) result.push(points[i]);
  }
  result.push(points[points.length - 1]);
  return result;
}
