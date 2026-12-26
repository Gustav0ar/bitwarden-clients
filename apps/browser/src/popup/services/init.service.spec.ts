import { TestBed } from "@angular/core/testing";
import { mock } from "jest-mock-extended";
import { EMPTY } from "rxjs";

import { AbstractThemingService } from "@bitwarden/angular/platform/services/theming/theming.service.abstraction";
import { AutomationDriver } from "@bitwarden/automation-driver";
import { TwoFactorService } from "@bitwarden/common/auth/two-factor";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { LogService } from "@bitwarden/common/platform/abstractions/log.service";
import { PlatformUtilsService } from "@bitwarden/common/platform/abstractions/platform-utils.service";
import { SdkLoadService } from "@bitwarden/common/platform/abstractions/sdk/sdk-load.service";
import { IpcService } from "@bitwarden/common/platform/ipc";
import { MigrationRunner } from "@bitwarden/common/platform/services/migration-runner";

import { ForegroundUnlockService } from "../../key-management/unlock/foreground-unlock.service";
import { PopupSizeService } from "../../platform/popup/layout/popup-size.service";
import { PopupViewCacheService } from "../../platform/popup/view-cache/popup-view-cache.service";

import { InitService } from "./init.service";

describe("InitService", () => {
  afterEach(() => {
    jest.useRealTimers();
    document.documentElement.className = "";
  });

  it("completes initialization without blocking on WASM SDK or IPC and starts them after paint", async () => {
    jest.useFakeTimers();

    const sizeService = mock<PopupSizeService>();
    sizeService.init.mockResolvedValue(undefined);
    const automationDriver = mock<AutomationDriver>();
    const platformUtilsService = mock<PlatformUtilsService>();
    platformUtilsService.isChrome.mockReturnValue(false);
    const i18nService = mock<I18nService>({ translationLocale: "en", locale$: EMPTY });
    i18nService.init.mockResolvedValue(undefined);
    const twoFactorService = mock<TwoFactorService>();
    const logService = mock<LogService>();
    const themingService = mock<AbstractThemingService>();
    const sdkLoadService = mock<SdkLoadService>();
    let resolveSdk!: () => void;
    sdkLoadService.loadAndInit.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveSdk = resolve;
        }),
    );
    const viewCacheService = mock<PopupViewCacheService>();
    viewCacheService.init.mockResolvedValue(undefined);
    const migrationRunner = mock<MigrationRunner>();
    migrationRunner.waitForCompletion.mockResolvedValue(undefined);
    const unlockService = mock<ForegroundUnlockService>();
    const ipcService = mock<IpcService>();
    ipcService.init.mockResolvedValue(undefined);

    TestBed.configureTestingModule({
      providers: [
        { provide: PopupSizeService, useValue: sizeService },
        { provide: AutomationDriver, useValue: automationDriver },
      ],
    });

    const service = TestBed.runInInjectionContext(
      () =>
        new InitService(
          platformUtilsService,
          i18nService,
          twoFactorService,
          logService,
          themingService,
          sdkLoadService,
          viewCacheService,
          migrationRunner,
          unlockService,
          ipcService,
          document,
        ),
    );

    await service.init()();

    // APP_INITIALIZER finished before SDK even started.
    expect(sdkLoadService.loadAndInit).not.toHaveBeenCalled();
    expect(ipcService.init).not.toHaveBeenCalled();
    expect(unlockService.init).toHaveBeenCalledTimes(1);
    expect(migrationRunner.waitForCompletion).toHaveBeenCalledTimes(1);
    expect(viewCacheService.init).toHaveBeenCalledTimes(1);
    expect(i18nService.init).toHaveBeenCalledTimes(1);
    expect(sizeService.init).toHaveBeenCalledTimes(1);

    // After the scheduled frame/timer fires, SDK loads and then connects IPC.
    jest.advanceTimersByTime(20);
    expect(sdkLoadService.loadAndInit).toHaveBeenCalledTimes(1);
    expect(ipcService.init).not.toHaveBeenCalled();

    resolveSdk();
    await Promise.resolve();
    expect(ipcService.init).toHaveBeenCalledTimes(1);
  });
});
