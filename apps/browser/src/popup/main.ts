import { enableProdMode, provideZoneChangeDetection } from "@angular/core";
import { platformBrowser } from "@angular/platform-browser";

import { CURRENT_VERSION } from "@bitwarden/state";

import { PopupSizeService } from "../platform/popup/layout/popup-size.service";
import AbstractChromeStorageService from "../platform/services/abstractions/abstract-chrome-storage-api.service";
import { BrowserPlatformUtilsService } from "../platform/services/platform-utils/browser-platform-utils.service";

import { AppModule } from "./app.module";

import "./scss";

const POPUP_STARTUP_LOCAL_KEYS = [
  "stateVersion",
  "global_account_accounts",
  "global_account_activeAccountId",
  "global_translation_locale",
  "global_popupStyle_popup-width",
  "global_theming_selection",
  "global_theming_compactMode",
  "global_animation_routing",
  "global_environment_environment",
  "global_config_byServer",
  "global_config_featureFlagOverrides",
  "global_applicationId_appId",
  "global_vaultBrowserIntroCarousel_introCarouselDismissed",
] as const;

const POPUP_STARTUP_SESSION_KEYS = ["defaultPasswordManagerSessionState"] as const;

// Kick off one batched read of small global startup keys in parallel with Angular bootstrap.
if (typeof chrome !== "undefined" && chrome.storage != null) {
  AbstractChromeStorageService.prefetchKeys(chrome.storage.local, POPUP_STARTUP_LOCAL_KEYS, {
    requiredStateVersion: CURRENT_VERSION,
  });
  AbstractChromeStorageService.prefetchKeys(chrome.storage.session, POPUP_STARTUP_SESSION_KEYS);
}

// We put these first to minimize the delay in window changing.
PopupSizeService.initBodyWidthFromLocalStorage();
// Should be removed once we deprecate support for Safari 16.0 and older. See Jira ticket [PM-1861]
if (BrowserPlatformUtilsService.shouldApplySafariHeightFix(window)) {
  document.documentElement.classList.add("safari_height_fix");
}

if (process.env.ENV === "production") {
  enableProdMode();
}

function init() {
  void platformBrowser().bootstrapModule(AppModule, {
    applicationProviders: [provideZoneChangeDetection()],
  });
}

init();
