type Bounds = { left: number; top: number; width: number; height: number };

export function PixelChangeBounds({ src, width, height, changes }: {
  src: string; width: number; height: number; changes: Bounds;
}) {
  return <svg viewBox={`0 0 ${width} ${height}`} className="max-h-64 w-full" role="img" aria-label="수정본의 변경 영역 경계">
    <image width={width} height={height} href={src} />
    <rect x={changes.left} y={changes.top} width={changes.width} height={changes.height}
      fill="none" stroke="white" strokeWidth={3} vectorEffect="non-scaling-stroke" />
    <rect x={changes.left} y={changes.top} width={changes.width} height={changes.height}
      fill="none" stroke="black" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
  </svg>;
}
