import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import { backupStatus, createProjectBackup, restoreProjectBackup } from "../server/backup-store.mjs";

const temporary: string[] = [];

function tempRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vision-engine-backup-test-"));
  temporary.push(root);
  return root;
}

function addProject(root: string, id: string, name: string) {
  const directory = path.join(root, "workspace", "projects", id);
  fs.mkdirSync(path.join(directory, "deliverables"), { recursive: true });
  fs.writeFileSync(path.join(directory, "project.json"), JSON.stringify({ name, createdAt: 1 }));
  fs.writeFileSync(path.join(directory, "GDD.md"), `# ${name}\n`);
  fs.writeFileSync(path.join(directory, "deliverables", "sample.bin"), Buffer.from([0, 1, 2, 255]));
  return directory;
}

afterEach(() => {
  for (const root of temporary.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe("프로젝트 백업과 비파괴 복원", () => {
  it("텍스트와 바이너리를 백업하고 기존 프로젝트는 복원본 사본으로 만든다", () => {
    const root = tempRoot();
    const original = addProject(root, "sample", "샘플 게임");
    const status = backupStatus(root);
    expect(status).toMatchObject({ projects: 1, files: 3 });

    const backup = createProjectBackup({ root, now: new Date("2026-09-10T00:00:00Z") });
    expect(backup.manifest).toMatchObject({ projectCount: 1, fileCount: 3 });
    const receipt = restoreProjectBackup(backup.buffer, { root, now: new Date("2026-09-11T00:00:00Z") });

    expect(receipt.imported).toHaveLength(1);
    expect(receipt.imported[0]).toMatchObject({ sourceId: "sample", copied: true });
    expect(fs.readFileSync(path.join(original, "GDD.md"), "utf-8")).toBe("# 샘플 게임\n");
    const restored = path.join(root, "workspace", "projects", receipt.imported[0].id);
    expect(fs.readFileSync(path.join(restored, "deliverables", "sample.bin"))).toEqual(Buffer.from([0, 1, 2, 255]));
    expect(JSON.parse(fs.readFileSync(path.join(restored, "project.json"), "utf-8"))).toMatchObject({
      name: "샘플 게임 (복원본)",
      sourceProjectId: "sample",
    });
  });

  it("앞 24자가 같은 긴 프로젝트도 각각 고유한 복원본을 만든다", () => {
    const root = tempRoot();
    const prefix = "a".repeat(24);
    for (const suffix of ["first", "second"]) addProject(root, prefix + suffix, suffix);
    const { imported } = restoreProjectBackup(createProjectBackup({ root }).buffer, { root });
    expect(new Set(imported.map(row => row.id)).size).toBe(2);
    for (const row of imported) {
      expect(row.id.length).toBeLessThanOrEqual(41);
      const dirs = path.join(root, "workspace", "projects");
      expect(fs.readFileSync(path.join(dirs, row.id, "GDD.md"))).toEqual(fs.readFileSync(path.join(dirs, row.sourceId, "GDD.md")));
    }
  });

  it("충돌 사본이 같은 백업에 포함된 다른 프로젝트의 원래 ID를 사용하지 않는다", () => {
    const source = tempRoot(), target = tempRoot();
    const now = new Date("2026-12-05T00:00:00Z");
    const other = "alpha-restore-" + now.getTime().toString(36).slice(-7);
    addProject(source, "alpha", "첫 번째");
    addProject(source, other, "두 번째");
    addProject(target, "alpha", "기존");
    const { imported } = restoreProjectBackup(createProjectBackup({ root: source }).buffer, { root: target, now });
    expect(imported.find(row => row.sourceId === other)).toMatchObject({ id: other, copied: false });
    expect(imported.find(row => row.sourceId === "alpha")?.id).toBe(other + "-1");
  });

  it("두 번째 사본을 게시할 때 경로 충돌이 발생하면 이번 사본만 회수하고 재시도할 수 있다", () => {
    const source = tempRoot(), target = tempRoot();
    addProject(source, "alpha", "첫 번째");
    addProject(source, "beta", "두 번째");
    const archive = createProjectBackup({ root: source }).buffer;
    const projects = path.join(target, "workspace", "projects");
    const rename = fs.renameSync;
    const publish = vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
      rename(from, to);
      if (to === path.join(projects, "alpha")) addProject(target, "beta", "동시에 추가된 프로젝트");
    });
    try {
      expect(() => restoreProjectBackup(archive, { root: target })).toThrow(/이미 있습니다/);
    } finally { publish.mockRestore(); }
    expect(fs.readdirSync(projects)).toEqual(["beta"]);
    expect(fs.readdirSync(path.join(target, "workspace", ".restore-staging"))).toEqual([]);
    const retry = restoreProjectBackup(archive, { root: target });
    expect(retry.imported).toHaveLength(2);
    expect(fs.readFileSync(path.join(projects, "beta", "GDD.md"), "utf8")).toBe("# 동시에 추가된 프로젝트\n");
    for (const row of retry.imported) {
      expect(fs.readFileSync(path.join(projects, row.id, "GDD.md"))).toEqual(
        fs.readFileSync(path.join(source, "workspace", "projects", row.sourceId, "GDD.md")));
    }
  });

  it("연속 복원한 프로젝트의 ID·이름·최근 열기 시각을 사본에 맞춘다", () => {
    const root = tempRoot(), original = addProject(root, "sample", "원정");
    const meta = { name: "원정", id: "sample", lastOpenedAt: 400 };
    fs.writeFileSync(path.join(original, "project.json"), JSON.stringify(meta));
    let id = "sample";
    for (let i = 0; i < 2; i++) {
      const backup = createProjectBackup({ root, projectId: id });
      const copy = restoreProjectBackup(backup.buffer, { root }).imported[0].id;
      const restored = JSON.parse(fs.readFileSync(path.join(root, "workspace", "projects", copy, "project.json"), "utf8"));
      expect(restored).toMatchObject({ id: copy, name: "원정 (복원본)", sourceProjectId: id });
      expect(restored).not.toHaveProperty("lastOpenedAt");
      id = copy;
    }
    expect(JSON.parse(fs.readFileSync(path.join(original, "project.json"), "utf8"))).toEqual(meta);
  });

  it("해시가 변조된 파일은 쓰기 전에 거부한다", () => {
    const root = tempRoot();
    addProject(root, "sample", "샘플 게임");
    const backup = createProjectBackup({ root });
    const document = JSON.parse(zlib.gunzipSync(backup.buffer).toString("utf-8"));
    document.projects[0].files[0].sha256 = "0".repeat(64);
    const tampered = zlib.gzipSync(Buffer.from(JSON.stringify(document)));

    expect(() => restoreProjectBackup(tampered, { root })).toThrow("무결성 검증");
    expect(backupStatus(root).projects).toBe(1);
  });

  it("경로 탈출이 포함된 백업은 거부한다", () => {
    const root = tempRoot();
    addProject(root, "sample", "샘플 게임");
    const backup = createProjectBackup({ root });
    const document = JSON.parse(zlib.gunzipSync(backup.buffer).toString("utf-8"));
    document.projects[0].files[0].path = "../outside.txt";
    const hostile = zlib.gzipSync(Buffer.from(JSON.stringify(document)));

    expect(() => restoreProjectBackup(hostile, { root })).toThrow("안전하지 않은 파일 경로");
    expect(fs.existsSync(path.join(root, "workspace", "outside.txt"))).toBe(false);
  });
});
