import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll } from "vitest";

// 테스트 파일과 그 자식 프로세스만 같은 임시 잠금 디렉터리를 사용한다.
const keys = ["TEMP", "TMP", "TMPDIR"] as const;
const original = keys.map(key => process.env[key]);
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ve-test-"));
for (const key of keys) process.env[key] = directory;

afterAll(() => {
  keys.forEach((key, index) => {
    const value = original[index];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  });
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
});
