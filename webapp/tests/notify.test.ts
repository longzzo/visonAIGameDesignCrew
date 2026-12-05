import { afterEach, beforeEach, expect, it, vi } from "vitest";
let notices: any[];
beforeEach(() => {
  vi.resetModules(); notices = [];
  vi.stubGlobal("localStorage", { getItem: () => "on" });
  vi.stubGlobal("document", { hasFocus: () => false });
  vi.stubGlobal("window", { focus: vi.fn() });
  vi.stubGlobal("Notification", class { static permission = "granted"; onclick: (() => void) | null = null; close = vi.fn(); constructor(public title: string, public options: any) { notices.push(this); } });
});
afterEach(() => vi.unstubAllGlobals());
it("알림을 누를 때만 캡처한 결과 열기 동작을 실행한다", async () => {
  const open = vi.fn(), { notify } = await import("../src/lib/notify");
  await notify("결과", "테스트 완료", { tag: "goal-project-id", onClick: open });
  expect(open).not.toHaveBeenCalled(); expect(notices[0].options.tag).toBe("goal-project-id");
  notices[0].onclick(); await Promise.resolve();
  expect(open).toHaveBeenCalledTimes(1); expect(notices[0].close).toHaveBeenCalled();
});
it("앱에 포커스가 있을 때 OS 알림을 띄우지 않는다", async () => {
  vi.stubGlobal("document", { hasFocus: () => true });
  const { notify } = await import("../src/lib/notify"); await notify("결과", "본문"); expect(notices).toHaveLength(0);
});
