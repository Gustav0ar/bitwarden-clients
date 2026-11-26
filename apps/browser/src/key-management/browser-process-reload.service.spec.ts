import { mock } from "jest-mock-extended";
import { of } from "rxjs";

import { AuthService } from "@bitwarden/common/auth/abstractions/auth.service";
import { AuthenticationStatus } from "@bitwarden/common/auth/enums/authentication-status";
import {
  VaultTimeoutAction,
  VaultTimeoutSettingsService,
} from "@bitwarden/common/key-management/vault-timeout";
import { mockAccountInfoWith, mockAccountServiceWith } from "@bitwarden/common/spec";
import { UserId } from "@bitwarden/user-core";

import { BrowserApi } from "../platform/browser/browser-api";
import BrowserPopupUtils from "../platform/browser/browser-popup-utils";

import { BackgroundBrowserBiometricsService } from "./biometrics/background-browser-biometrics.service";
import { BrowserProcessReloadService } from "./browser-process-reload.service";

jest.mock("./biometrics/standalone-linux-biometrics", () => ({ standaloneLinuxBiometrics: true }));

describe("BrowserProcessReloadService with standalone Linux biometrics", () => {
  const activeUserId = "active-user" as UserId;
  const otherUserId = "other-user" as UserId;
  const biometricsService = mock<BackgroundBrowserBiometricsService>();
  let service: BrowserProcessReloadService;

  beforeEach(async () => {
    jest.spyOn(BrowserApi, "reloadExtension").mockImplementation(() => {});
    jest.spyOn(BrowserPopupUtils, "waitForAllPopupsClose").mockResolvedValue(undefined);

    const accounts = mockAccountServiceWith(activeUserId);
    await accounts.addAccount(otherUserId, mockAccountInfoWith());
    const authService = mock<AuthService>();
    authService.getAuthStatus.mockResolvedValue(AuthenticationStatus.Locked);
    const settings = mock<VaultTimeoutSettingsService>();
    settings.getVaultTimeoutActionByUserId$.mockReturnValue(of(VaultTimeoutAction.Lock));
    service = new BrowserProcessReloadService(
      mock(),
      mock(),
      settings,
      accounts,
      mock(),
      authService,
      mock(),
      biometricsService,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  it("retains the native helper when a locked account depends on in-memory biometrics", async () => {
    biometricsService.needsProcessSurvival.mockImplementation(
      async (userId) => userId === otherUserId,
    );

    await service.reloadProcess();

    expect(BrowserApi.reloadExtension).not.toHaveBeenCalled();
  });

  it("reloads when standalone biometrics keys are persisted or absent", async () => {
    biometricsService.needsProcessSurvival.mockResolvedValue(false);

    await service.reloadProcess();

    expect(BrowserApi.reloadExtension).toHaveBeenCalledTimes(1);
  });
});
