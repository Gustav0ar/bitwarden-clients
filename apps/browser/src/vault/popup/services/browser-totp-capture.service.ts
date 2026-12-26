import { Injectable } from "@angular/core";

import { TotpCaptureService } from "@bitwarden/vault";

import { BrowserApi } from "../../../platform/browser/browser-api";
import BrowserPopupUtils from "../../../platform/browser/browser-popup-utils";

/**
 * Implementation of TotpCaptureService for the browser which captures the
 * TOTP secret from the currently visible tab.
 */
@Injectable()
export class BrowserTotpCaptureService implements TotpCaptureService {
  async captureTotpSecret() {
    const [screenshot, { default: qrcodeParser }] = await Promise.all([
      BrowserApi.captureVisibleTab(),
      import("qrcode-parser"),
    ]);
    const data = await qrcodeParser(screenshot);
    const url = new URL(data.toString());
    if (url.protocol === "otpauth:" && url.searchParams.has("secret")) {
      return data.toString();
    }
    return null;
  }

  canCaptureTotp(window: Window) {
    return !BrowserPopupUtils.inPopout(window);
  }
}
