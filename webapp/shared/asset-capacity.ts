export const MAX_ORIGINALS = 4;
export const MAX_RETOUCHES = 32;

export function retouchCount(candidates: readonly { retouch?: unknown }[]) {
  return candidates.filter(image => image.retouch).length;
}
