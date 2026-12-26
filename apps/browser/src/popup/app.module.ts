import { A11yModule } from "@angular/cdk/a11y";
import { OverlayModule, OVERLAY_DEFAULT_CONFIG } from "@angular/cdk/overlay";
import { CurrencyPipe, DatePipe } from "@angular/common";
import { NgModule } from "@angular/core";
import { BrowserModule } from "@angular/platform-browser";
import { BrowserAnimationsModule } from "@angular/platform-browser/animations";

import { JslibModule } from "@bitwarden/angular/jslib.module";
import {
  DefaultVaultHealthReportService,
  VaultHealthReportService,
} from "@bitwarden/common/dirt/vault-health/services";
import { LogService } from "@bitwarden/common/platform/abstractions/log.service";
import { CipherRiskService } from "@bitwarden/common/vault/abstractions/cipher-risk.service";
import { DialogModule, ToastModule, CalloutModule, LinkModule } from "@bitwarden/components";
import { safeProvider } from "@bitwarden/ui-common";

import { PopupFocusWrapDirective } from "../platform/popup/components/popup-focus-wrap.directive";
import { PopupTabNavigationComponent } from "../platform/popup/layout/popup-tab-navigation.component";

import { AppRoutingModule } from "./app-routing.module";
import { AppComponent } from "./app.component";
import { ServicesModule } from "./services/services.module";
import { TabsV2Component } from "./tabs-v2.component";

@NgModule({
  imports: [
    A11yModule,
    AppRoutingModule,
    ToastModule.forRoot({
      maxOpened: 2,
      autoDismiss: true,
      closeButton: true,
      positionClass: "toast-top-full-width",
    }),
    BrowserAnimationsModule,
    BrowserModule,
    JslibModule,
    OverlayModule,
    ServicesModule,
    DialogModule,
    PopupFocusWrapDirective,
    PopupTabNavigationComponent,
    CalloutModule,
    LinkModule,
  ],
  declarations: [AppComponent, TabsV2Component],
  exports: [CalloutModule],
  providers: [
    CurrencyPipe,
    DatePipe,
    { provide: OVERLAY_DEFAULT_CONFIG, useValue: { usePopover: false } },
    safeProvider({
      provide: VaultHealthReportService,
      useClass: DefaultVaultHealthReportService,
      deps: [CipherRiskService, LogService],
    }),
  ],
  bootstrap: [AppComponent],
})
export class AppModule {}
