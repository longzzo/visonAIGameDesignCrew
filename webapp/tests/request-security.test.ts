import { describe, expect, it } from "vitest";
import { directStudioRequest, hostnameAllowed, originMatchesRequest } from "../server/request-security.mjs";

it("원본과 역할 설정은 현재 PC의 직접 요청만 허용한다", () => {
  const headers = { host: "127.0.0.1:5199" }, socket = { remoteAddress: "127.0.0.1" };
  expect(directStudioRequest({ headers, socket })).toBe(true);
  expect(directStudioRequest({ headers: { host: "[::1]:5199", origin: "http://[::1]:5199" }, socket: { remoteAddress: "::1" } })).toBe(true);
  expect(directStudioRequest({ headers, socket: { remoteAddress: "192.0.2.1" } })).toBe(false);
  for (const extra of [{ host: "192.0.2.1" }, { forwarded: "" }, { "x-forwarded-host": "localhost" },
    { "x-real-ip": "127.0.0.1" }, { "sec-fetch-site": "same-site" }, { origin: "http://127.0.0.1:5200" }]) {
    expect(directStudioRequest({ headers: { ...headers, ...extra }, socket })).toBe(false);
  }
});

describe("로컬 API 요청 보안", () => {
  it("로컬·Tailscale 호스트만 허용한다", () => {
    expect(hostnameAllowed("127.0.0.1")).toBe(true);
    expect(hostnameAllowed("studio.tailnet.ts.net")).toBe(true);
    expect(hostnameAllowed("attacker.example")).toBe(false);
  });

  it("쓰기 Origin은 포트까지 Host와 정확히 일치해야 한다", () => {
    expect(originMatchesRequest("http://127.0.0.1:5199", "127.0.0.1:5199")).toBe(true);
    expect(originMatchesRequest("http://127.0.0.1:7777", "127.0.0.1:5199")).toBe(false);
    expect(originMatchesRequest("https://attacker.example", "127.0.0.1:5199")).toBe(false);
    expect(originMatchesRequest("", "127.0.0.1:5199")).toBe(true);
  });
});
