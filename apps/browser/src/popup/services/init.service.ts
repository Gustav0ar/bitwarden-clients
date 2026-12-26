import { inject, Inject, Injectable, DOCUMENT } from "@angular/core";

import { AbstractThemingService } from "@bitwarden/angular/platform/services/theming/theming.service.abstraction";
import { AutomationDriver } from "@bitwarden/automation-driver";
import { TwoFactorService } from "@bitwarden/common/auth/two-factor";
import { I18nService } from "@bitwarden/common/platform/abstractions/i18n.service";
import { LogService as LogServiceAbstraction } from "@bitwarden/common/platform/abstractions/log.service";
import { PlatformUtilsService } from "@bitwarden/common/platform/abstractions/platform-utils.service";
import { SdkLoadService } from "@bitwarden/common/platform/abstractions/sdk/sdk-load.service";
import { IpcService } from "@bitwarden/common/platform/ipc";
import { MigrationRunner } from "@bitwarden/common/platform/services/migration-runner";
import { limitPerformanceMeasurements } from "@bitwarden/logging";

import { ForegroundUnlockService } from "../../key-management/unlock/foreground-unlock.service";
import BrowserPopupUtils from "../../platform/browser/browser-popup-utils";
import { PopupSizeService } from "../../platform/popup/layout/popup-size.service";
import { registerAngularLocale } from "../../platform/popup/locales";
import { PopupViewCacheService } from "../../platform/popup/view-cache/popup-view-cache.service";

@Injectable()
export class InitService {
  private sizeService = inject(PopupSizeService);
  private automationDriver = inject(AutomationDriver);

  constructor(
    private platformUtilsService: PlatformUtilsService,
    private i18nService: I18nService,
    private twoFactorService: TwoFactorService,
    private logService: LogServiceAbstraction,
    private themingService: AbstractThemingService,
    private sdkLoadService: SdkLoadService,
    private viewCacheService: PopupViewCacheService,
    private readonly migrationRunner: MigrationRunner,
    private readonly unlockService: ForegroundUnlockService,
    private readonly ipcService: IpcService,
    @Inject(DOCUMENT) private document: Document,
  ) {}

  init() {
    return async () => {
      limitPerformanceMeasurements();
      this.unlockService.init();

      // Defer the 8 MB WASM SDK + IPC load until after the first painted frame so reading and
      // compiling WASM never stalls initial popup render; every SDK consumer awaits
      // `SdkLoadService.Ready`. Fall back to a 16ms timer if rAF is throttled.
      let sdkStarted = false;
      const startSdk = () => {
        if (sdkStarted) {
          return;
        }
        sdkStarted = true;
        void this.sdkLoadService
          .loadAndInit()
          .then(() => this.ipcService.init())
          .catch((error) => {
            this.logService.error("Failed to initialize SDK or IPC", error);
          });
      };
      const scheduleSdkAfterPaint = () => {
        if (typeof requestAnimationFrame === "function") {
          requestAnimationFrame(() => setTimeout(startSdk, 0));
        }
        setTimeout(startSdk, 16);
      };

      // Session-backed view cache does not depend on disk state migrations, so fetch both together.
      await Promise.all([this.migrationRunner.waitForCompletion(), this.viewCacheService.init()]);

      await Promise.all([
        this.i18nService
          .init()
          .then(() => registerAngularLocale(this.i18nService.translationLocale)),
        this.sizeService.init(),
      ]);
      this.i18nService.locale$.subscribe((locale) => {
        void registerAngularLocale(locale);
      });
      this.twoFactorService.init();

      this.automationDriver.attachToGlobal(self);

      const htmlEl = window.document.documentElement;
      this.themingService.applyThemeChangesTo(this.document);
      htmlEl.classList.add("locale_" + this.i18nService.translationLocale);

      scheduleSdkAfterPaint();

      // Workaround for slow performance on external monitors on Chrome + MacOS
      // See: https://bugs.chromium.org/p/chromium/issues/detail?id=971701#c64
      if (
        this.platformUtilsService.isChrome() &&
        navigator.platform.indexOf("Mac") > -1 &&
        BrowserPopupUtils.inPopup(window) &&
        (window.screenLeft < 0 ||
          window.screenTop < 0 ||
          window.screenLeft > window.screen.width ||
          window.screenTop > window.screen.height)
      ) {
        htmlEl.classList.add("force_redraw");
        this.logService.info("Force redraw is on");
      }
    };
  }
}
