import axios from "axios";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, changeRole, getPublicInvitation } from "./api";

function httpError(status: number) {
  return new axios.AxiosError("failed", "ERR_BAD_RESPONSE", undefined, undefined, {
    status,
    data: "<html></html>",
    statusText: "",
    headers: {},
    config: {} as never,
  });
}

/** `axios.request` / `axios.get` answering with the given statuses in turn (the last repeats). */
function stub(statuses: number[], data: unknown = { ok: true }) {
  const calls: number[] = [];
  const answer = async () => {
    const status = statuses[Math.min(calls.length, statuses.length - 1)];
    calls.push(status);
    if (status >= 400) throw httpError(status);
    return { status, data };
  };
  vi.spyOn(axios, "request").mockImplementation(answer as never);
  vi.spyOn(axios, "get").mockImplementation(answer as never);
  return calls;
}

describe("org api 503 retry", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("changeRole (PATCH) resends after two 503s", async () => {
    const calls = stub([503, 503, 200]);
    const result = changeRole("tok", "m1", "admin");
    await vi.runAllTimersAsync();
    await expect(result).resolves.toEqual({ ok: true });
    expect(calls).toHaveLength(3);
  });

  it("shows the restart message when 503 persists", async () => {
    stub([503]);
    const result = changeRole("tok", "m1", "admin").catch((e) => e);
    await vi.runAllTimersAsync();
    const error = await result;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.message).toMatch(/server is restarting/);
  });

  it("getPublicInvitation resends after 503", async () => {
    const calls = stub([503, 200]);
    const result = getPublicInvitation("t");
    await vi.runAllTimersAsync();
    await expect(result).resolves.toEqual({ ok: true });
    expect(calls).toHaveLength(2);
  });

  it("getPublicInvitation keeps the 404 message", async () => {
    stub([404]);
    await expect(getPublicInvitation("t")).rejects.toThrow("This invitation link isn't valid.");
  });
});
