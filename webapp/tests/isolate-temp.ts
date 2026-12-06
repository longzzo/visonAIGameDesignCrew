import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll } from "vitest";

// 테스트 파일과 그 자식 프로세스만 같은 임시 잠금 디렉터리를 사용한다.
const keys = ["TEMP", "TMP", "TMPDIR"] as const;
const original = keys.map(key => process.env[key]);
// Windows 러너의 TEMP는 8.3 별칭일 수 있다. 파일 변경 감시와 Unity 전송 기록이 사용하는 실제 경로로 맞춘다.
const directory = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), "ve-test-"));
for (const key of keys) process.env[key] = directory;

afterAll(() => {
  keys.forEach((key, index) => {
    const value = original[index];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  });
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 3 });
});
