import { mock } from "jest-mock-extended";

import { PlatformUtilsService } from "@bitwarden/common/platform/abstractions/platform-utils.service";
import { mockAccountInfoWith, mockAccountServiceWith } from "@bitwarden/common/spec";
import { UserId } from "@bitwarden/common/types/guid";
import { BiometricsCommands } from "@bitwarden/key-management";

import { BrowserApi } from "../../platform/browser/browser-api";

import { ForegroundBrowserBiometricsService } from "./foreground-browser-biometrics";
import * as standaloneBiometrics from "./standalone-linux-biometrics";

jest.mock("../../platform/browser/browser-api", () => ({
  BrowserApi: {
    sendMessageWithResponse: jest.fn(),
    permissionsGranted: jest.fn(),
  },
}));

describe("foreground browser biometrics service tests", function () {
  const platformUtilsService = mock<PlatformUtilsService>();

  beforeEach(() => {
    jest.resetAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("authenticateWithBiometrics", () => {
    it("returns false instead of throwing when biometric auth is denied without an error", async () => {
      const service = new ForegroundBrowserBiometricsService(platformUtilsService);
      (BrowserApi.sendMessageWithResponse as jest.Mock).mockResolvedValue({ result: false });

      await expect(service.authenticateWithBiometrics()).resolves.toBe(false);
    });

    it("throws when the background returns an error", async () => {
      const service = new ForegroundBrowserBiometricsService(platformUtilsService);
      (BrowserApi.sendMessageWithResponse as jest.Mock).mockResolvedValue({
        result: false,
        error: "failed",
      });

      await expect(service.authenticateWithBiometrics()).rejects.toBe("failed");
    });

    it("binds standalone verification to the caller's userId and rejects after switching accounts", async () => {
      jest.replaceProperty(standaloneBiometrics, "standaloneLinuxBiometrics", true);
      const userA = "00000000-0000-4000-8000-000000000001" as UserId;
      const userB = "00000000-0000-4000-8000-000000000002" as UserId;
      const accountService = mockAccountServiceWith(userA);
      await accountService.addAccount(userB, mockAccountInfoWith());
      const service = new ForegroundBrowserBiometricsService(platformUtilsService, accountService);

      (BrowserApi.sendMessageWithResponse as jest.Mock).mockResolvedValueOnce({ result: true });
      await expect(service.authenticateWithBiometrics(userA)).resolves.toBe(true);
      expect(BrowserApi.sendMessageWithResponse).toHaveBeenCalledWith(
        BiometricsCommands.AuthenticateWithBiometrics,
        { userId: userA },
      );

      await accountService.switchAccount(userB);
      await expect(service.authenticateWithBiometrics(userA)).resolves.toBe(false);
      expect(BrowserApi.sendMessageWithResponse).toHaveBeenCalledTimes(1);
    });
  });

  describe("canEnableBiometricUnlock", () => {
    const table: [boolean, boolean, boolean, boolean][] = [
      // canEnableBiometricUnlock from background, native permission granted, isSafari, expected

      // needs permission prompt; always allowed
      [true, false, false, true],
      [false, false, false, true],

      // is safari; depends on the status that the background service reports
      [false, false, true, false],
      [true, false, true, true],

      // native permissions granted; depends on the status that the background service reports
      [false, true, false, false],
      [true, true, false, true],

      // should never happen since safari does not use the permissions
      [false, true, true, false],
      [true, true, true, true],
    ];
    test.each(table)(
      "canEnableBiometric: %s, native permission granted: %s, isSafari: %s, expected: %s",
      async (canEnableBiometricUnlockBackground, granted, isSafari, expected) => {
        const service = new ForegroundBrowserBiometricsService(platformUtilsService);

        (BrowserApi.permissionsGranted as jest.Mock).mockResolvedValue(granted);
        (BrowserApi.sendMessageWithResponse as jest.Mock).mockResolvedValue({
          result: canEnableBiometricUnlockBackground,
        });
        platformUtilsService.isSafari.mockReturnValue(isSafari);

        const result = await service.canEnableBiometricUnlock();

        expect(result).toBe(expected);
      },
    );
  });
});
