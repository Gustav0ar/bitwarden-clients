import { mock } from "jest-mock-extended";

import { UserId } from "@bitwarden/common/types/guid";

import { BrowserApi } from "../../platform/browser/browser-api";

import { IDLE_DISCONNECT_MS, StandaloneLinuxBiometrics } from "./standalone-linux-biometrics";

function nativePort() {
  const onMessage = mock<chrome.runtime.Port["onMessage"]>();
  const onDisconnect = mock<chrome.runtime.Port["onDisconnect"]>();
  const port = mock<chrome.runtime.Port>({ onMessage, onDisconnect });
  return {
    port,
    reply: (value: unknown) => onMessage.addListener.mock.calls[0][0](value, port),
    disconnect: () => onDisconnect.addListener.mock.calls[0][0](port),
  };
}

describe("StandaloneLinuxBiometrics", () => {
  const userId = "00000000-0000-4000-8000-000000000001" as UserId;
  let client: StandaloneLinuxBiometrics;
  let host: ReturnType<typeof nativePort>;

  beforeEach(() => {
    jest.useFakeTimers();
    host = nativePort();
    jest.spyOn(BrowserApi, "connectNative").mockReturnValue(host.port);
    client = new StandaloneLinuxBiometrics();
  });

  afterEach(() => {
    host.disconnect();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it("reads ordered replies, preserves rejection reasons, and rejects malformed keys", async () => {
    const status = client.request({ op: "status", userId });
    const denied = client.request({ op: "authenticate" });
    const unlock = client.request({ op: "unlock", userId });
    host.reply({
      kind: "status",
      available: true,
      enrolled: true,
      persistent: false,
      keyringLocked: false,
    });
    host.reply({ kind: "rejected", reason: "denied" });
    host.reply({ kind: "unlock", userKeyB64: [] });

    expect(BrowserApi.connectNative).toHaveBeenCalledTimes(1);
    await expect(status).resolves.toEqual({
      kind: "status",
      available: true,
      enrolled: true,
      persistent: false,
      keyringLocked: false,
    });
    await expect(denied).resolves.toEqual({ kind: "rejected", reason: "denied" });
    await expect(unlock).resolves.toBeNull();
  });

  it.each([{ persistent: "false" }, { keyringLocked: null }])(
    "rejects malformed status flags %j",
    async (flags) => {
      const status = client.request({ op: "status", userId });
      host.reply({ kind: "status", available: true, enrolled: true, ...flags });
      await expect(status).resolves.toBeNull();
    },
  );

  it("shares adjacent status requests only for the same account and before the next write", async () => {
    const status = () => client.request({ op: "status", userId });
    const results = Promise.all([
      status(),
      status(),
      client.unenroll(userId),
      status(),
      client.request({ op: "status" }),
    ]);
    const reply = { kind: "status", available: true, enrolled: true };
    host.reply(reply);
    expect(host.port.postMessage).toHaveBeenLastCalledWith({ op: "unenroll", userId });
    host.reply({ kind: "ok" });
    host.reply({ ...reply, enrolled: false });
    expect(host.port.postMessage).toHaveBeenLastCalledWith({ op: "status" });
    host.disconnect();

    await expect(results).resolves.toMatchObject([
      reply,
      reply,
      { kind: "ok" },
      { enrolled: false },
      null,
    ]);
    expect(host.port.postMessage).toHaveBeenCalledTimes(4);
  });

  it("disconnects when idle in persistent mode but stays connected in memory-only mode", async () => {
    const memoryStatus = client.request({ op: "status", userId });
    host.reply({
      kind: "status",
      available: true,
      enrolled: true,
      persistent: false,
      keyringLocked: false,
    });
    await memoryStatus;

    jest.advanceTimersByTime(IDLE_DISCONNECT_MS * 2);
    expect(host.port.disconnect).not.toHaveBeenCalled();

    const persistentStatus = client.request({ op: "status", userId });
    host.reply({
      kind: "status",
      available: true,
      enrolled: true,
      persistent: true,
      keyringLocked: false,
    });
    await persistentStatus;

    jest.advanceTimersByTime(IDLE_DISCONNECT_MS);
    expect(host.port.disconnect).toHaveBeenCalledTimes(1);
  });

  it("scopes persistence to the active port and accepts legacy status replies", async () => {
    const first = client.request({ op: "provide", userId, userKeyB64: "A".repeat(88) });
    host.reply({ kind: "ok", persistent: true });
    await expect(first).resolves.toEqual({ kind: "ok", persistent: true });

    // Disconnects after idle even when no status op was sent on the persistent port.
    jest.advanceTimersByTime(IDLE_DISCONNECT_MS);
    expect(host.port.disconnect).toHaveBeenCalledTimes(1);

    // A memory-only replacement must not inherit the prior port's persistent flag.
    host = nativePort();
    jest.mocked(BrowserApi.connectNative).mockReturnValue(host.port);
    const second = client.request({ op: "provide", userId, userKeyB64: "A".repeat(88) });
    host.reply({ kind: "ok", persistent: false });
    await second;
    jest.advanceTimersByTime(IDLE_DISCONNECT_MS * 2);
    expect(host.port.disconnect).not.toHaveBeenCalled();

    // Legacy helpers that omit persistent/keyringLocked still parse and stay connected.
    const legacy = client.request({ op: "status", userId });
    host.reply({ kind: "status", available: true, enrolled: true });
    await expect(legacy).resolves.toEqual({
      kind: "status",
      available: true,
      enrolled: true,
      persistent: false,
      keyringLocked: false,
    });
    jest.advanceTimersByTime(IDLE_DISCONNECT_MS * 2);
    expect(host.port.disconnect).not.toHaveBeenCalled();
  });

  it("clears an outstanding request if the host disconnects and opens a fresh connection", async () => {
    const request = client.request({ op: "unlock", userId });
    host.disconnect();
    await expect(request).resolves.toBeNull();

    host = nativePort();
    jest.mocked(BrowserApi.connectNative).mockReturnValue(host.port);
    const status = client.request({ op: "status", userId });
    host.reply({
      kind: "status",
      available: true,
      enrolled: false,
      persistent: true,
      keyringLocked: true,
    });

    expect(BrowserApi.connectNative).toHaveBeenCalledTimes(2);
    await expect(status).resolves.toEqual({
      kind: "status",
      available: true,
      enrolled: false,
      persistent: true,
      keyringLocked: true,
    });
  });

  it("deletes the persisted enrollment on a new connection after canceling a prompt", async () => {
    const unlock = client.request({ op: "unlock", userId });
    const pendingHost = host;
    host = nativePort();
    jest.mocked(BrowserApi.connectNative).mockReturnValue(host.port);

    const removed = client.unenroll(userId);

    expect(pendingHost.port.disconnect).toHaveBeenCalledTimes(1);
    expect(host.port.postMessage).toHaveBeenCalledWith({ op: "unenroll", userId });
    host.reply({ kind: "ok" });
    await expect(unlock).resolves.toBeNull();
    await expect(removed).resolves.toEqual({ kind: "ok" });
  });
});
