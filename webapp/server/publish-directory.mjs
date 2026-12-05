import fs from "node:fs";

const transientWindowsErrors = new Set(["EACCES", "EBUSY", "EPERM"]);

/** 같은 볼륨에서 미리 작성한 디렉터리를 기존 데이터를 덮지 않고 게시한다. */
export function publishNewDirectory(source, destination) {
  const delays = process.platform === "win32" ? [30, 60, 120, 240] : [];
  for (let attempt = 0; ; attempt++) {
    const existing = fs.lstatSync(destination, { throwIfNoEntry: false });
    if (existing) {
      const error = new Error("대상 디렉터리가 이미 있습니다. 기존 데이터를 덮어쓰지 않습니다.");
      error.code = "EEXIST";
      throw error;
    }
    try {
      fs.renameSync(source, destination);
      return;
    } catch (error) {
      if (attempt >= delays.length || !transientWindowsErrors.has(error.code)) throw error;
      // 호출자와 작업 잠금의 수명을 그대로 유지하며 Windows의 일시적인 파일 핸들을 기다린다.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delays[attempt]);
    }
  }
}
