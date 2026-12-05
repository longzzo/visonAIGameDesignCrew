import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readKitEdit, saveKitEdit, transferBattleBalance } from "../server/kit-edit";
import { describe, expect, it } from "vitest";
import { mergeDataFile } from "../server/data-merge";
import { parseDataCsv, replaceDataCsvCell } from "../shared/data-csv";

const json = JSON.stringify;

describe("공동 데이터 저장의 3방향 비교", () => {
  it("같은 행의 서로 다른 필드와 새 행을 합친다", () => {
    const base = [{ id: "keeper", hp: 5, drops: 1 }];
    const saved = [{ id: "keeper", hp: 6, drops: 1 }, { id: "guardian", hp: 10, drops: 2 }];
    const mine = [{ id: "keeper", hp: 5, drops: 2 }];
    const result = mergeDataFile("balance.json", json(base), json(saved), json(mine));
    expect(result.conflicts).toEqual([]);
    expect(JSON.parse(result.content!)).toEqual([{ id: "keeper", hp: 6, drops: 2 }, saved[1]]);
  });

  it("같은 필드의 처음·서버·내 값을 보여주고 선택한 값을 반영한다", () => {
    const args = ["enemy.json", json({ enemy: { hp: 5, drops: 1 } }), json({ enemy: { hp: 7, drops: 2 } }),
      json({ enemy: { hp: 6, drops: 1 } })] as const;
    const { conflicts } = mergeDataFile(...args);
    expect(conflicts).toMatchObject([{ path: "enemy / hp", base: "5", mine: "6", saved: "7" }]);
    const result = mergeDataFile(...args, { [conflicts[0].key]: "mine" });
    expect(result.conflicts).toEqual([]);
    expect(JSON.parse(result.content!)).toEqual({ enemy: { hp: 6, drops: 2 } });
  });

  it("삭제와 편집이 겹치면 행을 통째로 선택하고 배열 재정렬 및 키 없는 구조는 추정하지 않는다", () => {
    const base = json([{ id: "a", hp: 5 }, { id: "b", hp: 1 }]);
    const mine = json([{ id: "a", hp: 6 }, { id: "b", hp: 1 }]);
    expect(mergeDataFile("enemies.json", base, json([{ id: "b", hp: 1 }]), mine).conflicts[0].path).toBe("행 a");
    expect(mergeDataFile("enemies.json", base, json([{ id: "b", hp: 1 }, { id: "a", hp: 5 }]), mine).conflicts[0].path).toBe("파일 전체");
    expect(mergeDataFile("numbers.json", "[1,2]", "[1,3]", "[4,2]").conflicts[0].path).toBe("파일 전체");
  });

  it("CSV 줄바꿈·쉼표·따옴표를 보존한 채 같은 id의 독립 셀을 합친다", () => {
    const base = '\uFEFFid,hp,note\r\nkeeper,5,"gate, water"\r\n';
    const saved = base.replace(",5,", ",7,");
    const mine = '\uFEFFid,hp,note\r\nkeeper,5,"two\r\n""words"""\r\n';
    const out = mergeDataFile("enemy.csv", base, saved, mine);
    expect(out.conflicts).toEqual([]);
    expect(out.content?.startsWith("\uFEFF")).toBe(true);
    expect(parseDataCsv(out.content!)[1]).toEqual(["keeper", "7", 'two\r\n"words"']);
  });

  it("CSV 헤더나 중복 id는 자동 병합하지 않는다", () => {
    const base = "id,hp\nkeeper,5\n";
    const mine = "id,hp\nkeeper,7\n";
    expect(mergeDataFile("enemy.csv", base, "name,hp\nkeeper,6\n", mine).conflicts[0].path).toBe("파일 전체");
    expect(mergeDataFile("enemy.csv", base, base + "keeper,6\n", mine).conflicts[0].path).toBe("파일 전체");
  });
});

it("한 셀만 변경하며 BOM, 혼합 줄바꿈, 인용과 나머지 바이트를 보존한다", () => {
  const table = '\uFEFF"이름",피해\r\n"a\n""b""",25\n마지막,';
  const changed = replaceDataCsvCell(table, 1, 1, '1,2');
  expect(changed).toBe(table.replace('25', '"1,2"'));
  expect(replaceDataCsvCell(changed, 2, 1, '3')).toBe(changed + '3');
  expect(parseDataCsv(changed)[1]).toEqual(['a\n"b"', '1,2']);
});
it("짧은 행의 누락 열을 편집해도 인접 행과 기존 인용은 보존한다", () => {
  const table = '\uFEFFid,피해,간격\r\n"보스"\r\n용사,2,1';
  const changed = replaceDataCsvCell(table, 1, 2, '0,5');
  expect(changed).toBe(table.replace('"보스"', '"보스",,"0,5"'));
  expect(parseDataCsv(changed)[1]).toEqual(["보스", "", "0,5"]);
});

it("동료가 저장한 표의 인용·줄바꿈·마지막 줄을 보존하고 독립 편집을 병합한다", () => {
  const base = '\uFEFF"id",hp,"speed"\r\na,"10",2\nb,15,3';
  const saved = base.replace('"10"', '"20"');
  const mine = base.replace(',2\n', ',4\n');
  expect(mergeDataFile("stats.csv", base, saved, mine)).toEqual({
    conflicts: [], content: saved.replace(',2\n', ',4\n'),
  });
});

it.each(["mine","saved"] as const)("동료가 충돌을 해소해도 이전 선택을 자동 적용하지 않는다 · %s", choice => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(),"ve-reconfirm-"));
  try {
    const file = "BattleBalance.json", target = path.join(project,"kit",file);
    const state = (p:number,v:number) => json({schema:1,pressureWindupTicks:p,ventWarningTicks:v});
    fs.mkdirSync(path.dirname(target));
    fs.writeFileSync(target,state(52,60));
    const base = readKitEdit(project,file);
    const draft = {base:base.content,baseVersion:base.version,content:state(90,60)};
    fs.writeFileSync(target,state(72,100));
    const first = saveKitEdit(project,file,draft);
    if(first.ok) throw Error("충돌 누락");
    fs.writeFileSync(target,state(52,120));
    const next = saveKitEdit(project,file,{...draft,choices:{[first.conflicts[0].key]:"saved"},conflictVersion:first.currentVersion});
    if(next.ok) throw Error("이전 선택이 무시되고 초안이 저장됨");
    expect(fs.readFileSync(target,"utf8")).toBe(state(52,120));
    expect(JSON.parse(next.conflicts[0].mine)).toEqual(JSON.parse(state(90,120)));
    expect(saveKitEdit(project,file,{...draft,choices:{[next.conflicts[0].key]:choice},conflictVersion:next.currentVersion}).ok).toBe(true);
    expect(JSON.parse(fs.readFileSync(target,"utf8"))).toEqual(JSON.parse(state(choice==="mine"?90:52,120)));
  } finally { fs.rmSync(project,{recursive:true,force:true}); }
});

it("충돌 미리보기는 동료가 따로 바꾼 수치를 유지하고 재충돌하면 최신 값을 보여준다", () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "ve-merged-preview-"));
  try {
    const file = "BattleBalance.json", target = path.join(project,"kit",file);
    const state = (p:number,v:number) => json({schema:1,pressureWindupTicks:p,ventWarningTicks:v});
    fs.mkdirSync(path.dirname(target));
    fs.writeFileSync(target,state(52,60));
    const base = readKitEdit(project,file);
    const draft = {base:base.content,baseVersion:base.version,content:state(90,60)};
    fs.writeFileSync(target,state(72,100));
    const first = saveKitEdit(project,file,draft);
    if (first.ok) throw Error("동일 수치 충돌 누락");
    expect(JSON.parse(first.battlePreview!)).toEqual(JSON.parse(state(72,100)));
    fs.writeFileSync(target,state(75,120));
    const choices = {[first.conflicts[0].key]:"mine"};
    const second = saveKitEdit(project,file,{...draft,choices,conflictVersion:first.currentVersion});
    if (second.ok) throw Error("오래된 선택으로 저장됨");
    expect(JSON.parse(second.battlePreview!)).toEqual(JSON.parse(state(75,120)));
    expect(fs.readFileSync(target,"utf8")).toBe(state(75,120));
    expect(saveKitEdit(project,file,{...draft,choices,conflictVersion:second.currentVersion}).ok).toBe(true);
    expect(JSON.parse(fs.readFileSync(target,"utf8"))).toEqual(JSON.parse(state(90,120)));
  } finally { fs.rmSync(project,{recursive:true,force:true}); }
});

it("다른 기획자의 변경과 합친 전투 밸런스가 규격을 벗어나면 파일을 보존한다", () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "ve-timing-merge-"));
  try {
    const file = "BattleBalance.json";
    const balance = { schema: 1, pressureWindupTicks: 52, ventWarningTicks: 60 };
    fs.mkdirSync(path.join(project, "kit"));
    const pathname = path.join(project, "kit", file);
    fs.writeFileSync(pathname, json(balance));
    const base = readKitEdit(project, file);
    const external = json({ ...balance, ventWarningTicks: 181 });
    fs.writeFileSync(pathname, external);
    expect(() => saveKitEdit(project, file, { base: base.content, baseVersion: base.version,
      content: json({ ...balance, pressureWindupTicks: 90 }) })).toThrow("36~180틱");
    expect(fs.readFileSync(pathname, "utf8")).toBe(external);
  } finally { fs.rmSync(project, { recursive: true, force: true }); }
});

it("Unity 전송은 예고 시간 외 필드의 추가·삭제·변경을 거부하고 동일한 확장 설정은 보존한다", () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "ve-cue-fields-"));
  try {
    const workdir = path.join(project, "Unity");
    const resources = path.join(workdir, "Assets/Resources/VisionEngine");
    fs.mkdirSync(resources, { recursive: true });
    fs.mkdirSync(path.join(workdir, "ProjectSettings"));
    fs.writeFileSync(path.join(workdir, "ProjectSettings/ProjectVersion.txt"), "m_EditorVersion: 6000.3.10f1");
    fs.mkdirSync(path.join(project, "kit"));
    const file = "BattleBalance.json", target = path.join(resources, file);
    const balance = {schema: 1, pressureWindupTicks: 119, ventWarningTicks: 60};
    const source = json({...balance, boss: {phases: [1, 3], loop: true}});
    fs.writeFileSync(path.join(project, "kit", file), source);
    const request = {workdir, sourceVersion: readKitEdit(project, file).version!};
    for (const extra of [{}, {boss: {phases: [1, 2], loop: true}}, {boss: {phases: [1, 3], loop: true}, custom: null}]) {
      const original = json({...balance, pressureWindupTicks: 90, ...extra});
      fs.writeFileSync(target, original);
      for (const action of ["preview", "apply"]) {
        expect(() => transferBattleBalance(project, {...request, action})).toThrow("전투 예고 외 설정이 다릅니다");
        expect(fs.readFileSync(target, "utf8")).toBe(original);
      }
    }
    fs.writeFileSync(target, json({...balance, pressureWindupTicks: 90, boss: {loop: true, phases: [1, 3]}}));
    const original = fs.readFileSync(target,"utf8");
    const preview = transferBattleBalance(project, {...request, action: "preview"});
    transferBattleBalance(project, {...request, action: "apply", targetVersion: preview.targetVersion!});
    expect(fs.readFileSync(target, "utf8")).toBe(source);
    const undo = transferBattleBalance(project,{...request,action:"preview"}).undo!;
    const restore = () => transferBattleBalance(project,{...request,action:"undo",undoVersion:undo.version});
    fs.writeFileSync(target,source+" ");
    expect(restore).toThrow("변경");
    expect(fs.readFileSync(target,"utf8")).toBe(source+" ");
    fs.writeFileSync(target,source);
    restore();
    expect(fs.readFileSync(target,"utf8")).toBe(original);
    expect(restore).toThrow("변경");
  } finally { fs.rmSync(project, {recursive: true, force: true}); }
});
