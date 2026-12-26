import { ChangeDetectionStrategy, Component } from "@angular/core";
import { RouterOutlet } from "@angular/router";

import { CollectionService } from "@bitwarden/admin-console/common";
import { BitwardenLogo } from "@bitwarden/assets/svg";
import { SvgModule, TypographyModule } from "@bitwarden/components";
import {
  ImportShellProgressComponent,
  importShellProviders,
  KEEPER_SSO_TAB_MONITOR,
  LASTPASS_IMPORT_PAGE_FOCUS,
} from "@bitwarden/importer-ui";
import { I18nPipe } from "@bitwarden/ui-common";

import { PopupPageComponent } from "../../../../platform/popup/layout/popup-page.component";

import { BrowserKeeperSsoTabMonitor } from "./browser-keeper-sso-tab-monitor";
import { BrowserLastPassImportPageFocus } from "./browser-lastpass-import-page-focus";

@Component({
  templateUrl: "import-shell-browser.component.html",
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    PopupPageComponent,
    SvgModule,
    TypographyModule,
    I18nPipe,
    ImportShellProgressComponent,
    RouterOutlet,
  ],
  providers: [
    ...importShellProviders(CollectionService),
    { provide: KEEPER_SSO_TAB_MONITOR, useClass: BrowserKeeperSsoTabMonitor },
    { provide: LASTPASS_IMPORT_PAGE_FOCUS, useClass: BrowserLastPassImportPageFocus },
  ],
})
export class ImportShellBrowserComponent {
  protected readonly logo = BitwardenLogo;
}
