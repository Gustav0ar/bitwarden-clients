import { mock, MockProxy } from "jest-mock-extended";
import { Subject } from "rxjs";

import { LogService } from "@bitwarden/logging";
import { AbstractStorageService, StorageUpdate } from "@bitwarden/storage-core";

import { CURRENT_VERSION, currentVersion, waitForMigrations } from "./migrate";

describe("currentVersion", () => {
  let storage: MockProxy<AbstractStorageService>;
  let logService: MockProxy<LogService>;

  beforeEach(() => {
    storage = mock();
    logService = mock();
  });

  it("should return -1 if no version", async () => {
    storage.get.mockReturnValueOnce(null);
    expect(await currentVersion(storage, logService)).toEqual(-1);
  });

  it("should return version", async () => {
    storage.get.calledWith("stateVersion").mockReturnValueOnce(1 as any);
    expect(await currentVersion(storage, logService)).toEqual(1);
  });

  it("should return version from global", async () => {
    storage.get.calledWith("stateVersion").mockReturnValueOnce(null);
    storage.get.calledWith("global").mockReturnValueOnce({ stateVersion: 1 } as any);
    expect(await currentVersion(storage, logService)).toEqual(1);
  });

  it("should prefer root version to global", async () => {
    storage.get.calledWith("stateVersion").mockReturnValue(1 as any);
    storage.get.calledWith("global").mockReturnValue({ stateVersion: 2 } as any);
    expect(await currentVersion(storage, logService)).toEqual(1);
  });
});

describe("waitForMigrations", () => {
  const log = mock<LogService>();

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("rechecks the stored version on a save without waiting out the backoff", async () => {
    const updates = new Subject<StorageUpdate>();
    const storage = Object.assign(mock<AbstractStorageService>(), {
      updates$: updates.asObservable(),
    });
    storage.get.mockResolvedValue(CURRENT_VERSION - 1);
    const done = jest.fn();
    const waiting = waitForMigrations(storage, log).then(done);
    await jest.advanceTimersByTimeAsync(2200);
    const reads = storage.get.mock.calls.length;
    updates.next({ key: "unrelated", updateType: "save" });
    updates.next({ key: "stateVersion", updateType: "save" });
    await jest.advanceTimersByTimeAsync(0);
    expect(storage.get).toHaveBeenCalledTimes(reads + 1);
    expect(done).not.toHaveBeenCalled();

    storage.get.mockResolvedValue(CURRENT_VERSION);
    updates.next({ key: "stateVersion", updateType: "save" });
    await jest.advanceTimersByTimeAsync(0);
    expect(done).toHaveBeenCalledTimes(1);
    await waiting;
    expect(updates.observed).toBe(false);
    expect(jest.getTimerCount()).toBe(0);
  });

  it("keeps the bounded polling fallback if storage never signals completion", async () => {
    const storage = mock<AbstractStorageService>();
    storage.get.mockResolvedValue(CURRENT_VERSION - 1);
    const done = jest.fn();
    const waiting = waitForMigrations(storage, log).then(done);
    await jest.advanceTimersByTimeAsync(8189);
    expect(done).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    await waiting;
    expect(done).toHaveBeenCalledTimes(1);
  });
});
