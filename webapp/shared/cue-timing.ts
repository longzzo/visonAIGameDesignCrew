export const CUE_TIMING_MAX_BYTES = 240 * 1024;

export type CueTimingSummary = {
  id: string;
  buildGuid: string;
  unity: string;
  graphics: string;
  driver: string;
  graphicsApi: string;
  renderedScene: string;
  renderPipeline: string;
  width: number;
  height: number;
  qualityLevel: number;
  antialiasing: number;
  vSync: number;
  ticksPerSecond: number;
  cueTargetFps: number;
  gpuTargetFps: number;
  warmupFrames: number;
  collectionFrames: number;
  cues: { kind: "pressure" | "charge" | "steam"; highContrast: boolean; ticks: number; frames: number; elapsedMs: number }[];
  windows: { rings: number; cpuSamples: number; gpuSamples: number; cpuP95: number | null; gpuP95: number | null }[];
  gpuWorstDelta: number | null;
};

export const CUE_NAMES = { pressure: "압력파", charge: "돌진", steam: "증기 분출" };
export const CUE_MIN_MS = 600;
export const CUE_GPU_DELTA_MS = 2;
