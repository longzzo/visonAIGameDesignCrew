export type GddChoice = "mine" | "saved";

export interface GddConflict {
  key: string;
  title: string;
  base: string;
  saved: string;
  mine: string;
}

export interface GddResolution {
  revision: string;
  choices: Record<string, GddChoice>;
}
