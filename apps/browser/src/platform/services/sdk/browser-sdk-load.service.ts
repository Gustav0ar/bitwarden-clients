import { LogService } from "@bitwarden/common/platform/abstractions/log.service";
import { SdkLoadService } from "@bitwarden/common/platform/abstractions/sdk/sdk-load.service";
import { importSdkWasm } from "@bitwarden/common/platform/services/sdk/wasm-simd";
import * as sdk from "@bitwarden/sdk-internal";

import { BrowserApi } from "../../browser/browser-api";

// Due to using webpack as bundler, sync imports will return an async module. Since we do support
// top level awaits, we define a promise we can await in the `load` function.
let loadingPromise: Promise<any> | undefined;

// Manifest v3 does not support dynamic imports after initial evaluation in the service worker.
// Extension pages (popup/sidebar/popout) have `globalThis.window` and load WASM on demand after first paint.
if (typeof globalThis.window === "undefined" && BrowserApi.isManifestVersion(3)) {
  loadingPromise = importSdkWasm();
}

// Manifest v2 and extension pages load dynamically so the 8 MB WASM does not block initial render.
async function importModule(): Promise<any> {
  if (loadingPromise != null) {
    return await loadingPromise;
  }

  loadingPromise = importSdkWasm();
  return await loadingPromise;
}

export class BrowserSdkLoadService extends SdkLoadService {
  constructor(readonly logService: LogService) {
    super();
  }

  async load(): Promise<void> {
    const startTime = performance.now();
    (sdk as any).init(await importModule());
    const endTime = performance.now();

    this.logService.info(`WASM SDK loaded in ${Math.round(endTime - startTime)}ms`);
  }
}
