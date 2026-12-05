import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { publishNewDirectory } from "../server/publish-directory.mjs";

describe("준비된 디렉터리 게시", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "ve-publish-"));
  const source = path.join(temp, "stage");
  const destination = path.join(temp, "final");

  afterAll(() => fs.rmSync(temp, { recursive: true, force: true }));
  afterEach(() => {
    vi.restoreAllMocks();
    for (const directory of [source, destination]) fs.rmSync(directory, { recursive: true, force: true });
  });

  it.skipIf(process.platform !== "win32")("Windows 임시 공유 위반 뒤 같은 디렉터리를 게시한다", () => {
    fs.mkdirSync(source);
    const rename = vi.spyOn(fs, "renameSync").mockImplementationOnce(() => {
      throw Object.assign(new Error("일시적 점유"), { code: "EPERM" });
    });
    publishNewDirectory(source, destination);
    expect(rename).toHaveBeenCalledTimes(2);
    expect(fs.existsSync(destination)).toBe(true);
    expect(fs.existsSync(source)).toBe(false);
  });

  it("기존 경로를 남기고 새 디렉터리를 게시하지 않는다", () => {
    fs.mkdirSync(source);
    fs.mkdirSync(destination);
    const rename = vi.spyOn(fs, "renameSync");
    expect(() => publishNewDirectory(source, destination)).toThrow(/이미 있습니다/);
    expect(rename).not.toHaveBeenCalled();
    expect(fs.existsSync(source)).toBe(true);
    expect(fs.existsSync(destination)).toBe(true);
  });
});
