import AbstractChromeStorageService, {
  objToStore,
  serializationIndicator,
} from "./abstract-chrome-storage-api.service";

class TestChromeStorageApiService extends AbstractChromeStorageService {}

describe("objectToStore", () => {
  it("converts an object to a tagged string", () => {
    const obj = { key: "value" };
    const result = objToStore(obj);
    expect(result).toEqual({
      [serializationIndicator]: true,
      value: JSON.stringify(obj),
    });
  });

  it("converts a set to an array prior to serialization", () => {
    const obj = new Set(["value"]);
    const result = objToStore(obj);
    expect(result).toEqual({
      [serializationIndicator]: true,
      value: JSON.stringify(Array.from(obj)),
    });
  });

  it("does nothing to null", () => {
    expect(objToStore(null)).toEqual(null);
  });
});

describe("ChromeStorageApiService", () => {
  let service: TestChromeStorageApiService;
  let store: Record<any, any>;

  beforeEach(() => {
    store = {};

    service = new TestChromeStorageApiService(chrome.storage.local);
  });

  describe("save", () => {
    let setMock: jest.Mock;

    beforeEach(() => {
      // setup save
      setMock = chrome.storage.local.set as jest.Mock;
      setMock.mockImplementation((data, callback) => {
        Object.assign(store, data);
        callback();
      });
    });

    afterEach(() => {
      (chrome.runtime.lastError as any) = undefined;
    });

    it("uses `objToStore` to prepare a value for set", async () => {
      const key = "key";
      const value = { key: "value" };
      await service.save(key, value);
      expect(setMock).toHaveBeenCalledWith(
        {
          [key]: objToStore(value),
        },
        expect.any(Function),
      );
    });

    it("removes the key when the value is null", async () => {
      const removeMock = chrome.storage.local.remove as jest.Mock;
      removeMock.mockImplementation((key, callback) => {
        delete store[key];
        callback();
      });
      const key = "key";
      await service.save(key, null);
      expect(removeMock).toHaveBeenCalledWith(key, expect.any(Function));
    });

    it("translates chrome.runtime.lastError to promise rejection", async () => {
      setMock.mockImplementation((data, callback) => {
        (chrome.runtime.lastError as any) = new Error("Test Error");
        callback();
      });

      await expect(async () => await service.save("test", {})).rejects.toThrow("Test Error");
    });
  });

  describe("get", () => {
    let getMock: jest.Mock;
    const key = "key";

    beforeEach(() => {
      // setup get
      getMock = chrome.storage.local.get as jest.Mock;
      getMock.mockImplementation((key, callback) => {
        callback({ [key]: store[key] });
      });
    });

    afterEach(() => {
      (chrome.runtime.lastError as any) = undefined;
    });

    it("returns a stored value when it is serialized", async () => {
      const value = { key: "value" };
      store[key] = objToStore(value);
      const result = await service.get(key);
      expect(result).toEqual(value);
    });

    it("returns a stored value when it is not serialized", async () => {
      const value = "value";
      store[key] = value;
      const result = await service.get(key);
      expect(result).toEqual(value);
    });

    it("returns null when the key does not exist", async () => {
      const result = await service.get("key");
      expect(result).toBeNull();
    });

    it("returns null when the stored object is null", async () => {
      store[key] = null;

      const result = await service.get(key);
      expect(result).toBeNull();
    });

    it("translates chrome.runtime.lastError to promise rejection", async () => {
      getMock.mockImplementation((key, callback) => {
        (chrome.runtime.lastError as any) = new Error("Test Error");
        callback();
        (chrome.runtime.lastError as any) = undefined;
      });

      await expect(async () => await service.get("test")).rejects.toThrow("Test Error");
    });

    it("batches concurrent get calls within the same microtask into one storage call", async () => {
      store["a"] = objToStore({ v: 1 });
      store["b"] = objToStore({ v: 2 });
      getMock.mockClear();
      getMock.mockImplementation((keys, callback) => {
        const keyList = Array.isArray(keys) ? keys : [keys];
        const out: Record<string, unknown> = {};
        for (const k of keyList) {
          out[k] = store[k];
        }
        callback(out);
      });

      const [a, b, missing] = await Promise.all([
        service.get("a"),
        service.get("b"),
        service.get("missing"),
      ]);

      expect(getMock).toHaveBeenCalledTimes(1);
      expect(getMock).toHaveBeenCalledWith(["a", "b", "missing"], expect.any(Function));
      expect(a).toEqual({ v: 1 });
      expect(b).toEqual({ v: 2 });
      expect(missing).toBeNull();
    });
  });

  describe("prefetchKeys", () => {
    let getMock: jest.Mock;
    let setMock: jest.Mock;
    let onChangedListeners: Set<(changes: Record<string, chrome.storage.StorageChange>) => void>;
    let fakeArea: chrome.storage.StorageArea;

    beforeEach(() => {
      onChangedListeners = new Set();
      getMock = jest.fn((keys, callback) => {
        const keyList = Array.isArray(keys) ? keys : [keys];
        const out: Record<string, unknown> = {};
        for (const k of keyList) {
          out[k] = store[k];
        }
        callback(out);
      });
      setMock = jest.fn((data, callback) => {
        Object.assign(store, data);
        callback();
      });
      fakeArea = {
        get: getMock,
        set: setMock,
        remove: jest.fn((k, cb) => {
          delete store[k];
          cb();
        }),
        onChanged: {
          addListener: jest.fn((fn) => onChangedListeners.add(fn)),
          removeListener: jest.fn((fn) => onChangedListeners.delete(fn)),
        },
      } as unknown as chrome.storage.StorageArea;
      service = new TestChromeStorageApiService(fakeArea);
    });

    it("serves prefetched keys once without extra storage reads and invalidates on write", async () => {
      store["stateVersion"] = 87;
      store["alpha"] = objToStore("first");
      store["beta"] = objToStore("second");

      AbstractChromeStorageService.prefetchKeys(fakeArea, ["stateVersion", "alpha", "beta"], {
        requiredStateVersion: 87,
      });
      expect(getMock).toHaveBeenCalledTimes(1);

      expect(await service.get("alpha")).toBe("first");
      expect(getMock).toHaveBeenCalledTimes(1);

      // Saving invalidates unread prefetched entry so subsequent reads see the new value.
      await service.save("beta", "updated");
      expect(await service.get("beta")).toBe("updated");
      expect(getMock).toHaveBeenCalledTimes(2);
    });

    it("discards prefetched values when stateVersion is below requiredStateVersion", async () => {
      store["stateVersion"] = 86;
      store["alpha"] = objToStore("stale");

      AbstractChromeStorageService.prefetchKeys(fakeArea, ["stateVersion", "alpha"], {
        requiredStateVersion: 87,
      });
      expect(getMock).toHaveBeenCalledTimes(1);

      store["alpha"] = objToStore("migrated");
      expect(await service.get("alpha")).toBe("migrated");
      expect(getMock).toHaveBeenCalledTimes(2);
    });

    it("invalidates unread prefetched keys when storage onChanged fires", async () => {
      store["alpha"] = objToStore("old");

      AbstractChromeStorageService.prefetchKeys(fakeArea, ["alpha"]);
      store["alpha"] = objToStore("changed");
      for (const listener of onChangedListeners) {
        listener({ alpha: { newValue: store["alpha"] } });
      }

      expect(await service.get("alpha")).toBe("changed");
      expect(getMock).toHaveBeenCalledTimes(2);
    });
  });
});
