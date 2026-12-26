import { registerLocaleData } from "@angular/common";

type LocaleModule = { default: unknown };

const registeredLocales = new Set<string>(["en", "en-us"]);

const localeLoaders: Record<string, () => Promise<[LocaleModule, LocaleModule?]>> = {
  ar: () => Promise.all([import("@angular/common/locales/ar")]),
  az: () => Promise.all([import("@angular/common/locales/az")]),
  be: () => Promise.all([import("@angular/common/locales/be")]),
  bg: () => Promise.all([import("@angular/common/locales/bg")]),
  bn: () => Promise.all([import("@angular/common/locales/bn")]),
  bs: () => Promise.all([import("@angular/common/locales/bs")]),
  ca: () => Promise.all([import("@angular/common/locales/ca")]),
  cs: () => Promise.all([import("@angular/common/locales/cs")]),
  cy: () => Promise.all([import("@angular/common/locales/cy")]),
  da: () => Promise.all([import("@angular/common/locales/da")]),
  de: () => Promise.all([import("@angular/common/locales/de")]),
  el: () => Promise.all([import("@angular/common/locales/el")]),
  "en-gb": () => Promise.all([import("@angular/common/locales/en-GB")]),
  "en-in": () => Promise.all([import("@angular/common/locales/en-IN")]),
  es: () => Promise.all([import("@angular/common/locales/es")]),
  et: () => Promise.all([import("@angular/common/locales/et")]),
  eu: () => Promise.all([import("@angular/common/locales/eu")]),
  fa: () => Promise.all([import("@angular/common/locales/fa")]),
  fi: () => Promise.all([import("@angular/common/locales/fi")]),
  fil: () => Promise.all([import("@angular/common/locales/fil")]),
  fr: () => Promise.all([import("@angular/common/locales/fr")]),
  gl: () => Promise.all([import("@angular/common/locales/gl")]),
  he: () => Promise.all([import("@angular/common/locales/he")]),
  hi: () => Promise.all([import("@angular/common/locales/hi")]),
  hr: () => Promise.all([import("@angular/common/locales/hr")]),
  hu: () => Promise.all([import("@angular/common/locales/hu")]),
  id: () => Promise.all([import("@angular/common/locales/id")]),
  it: () => Promise.all([import("@angular/common/locales/it")]),
  ja: () => Promise.all([import("@angular/common/locales/ja")]),
  ka: () => Promise.all([import("@angular/common/locales/ka")]),
  km: () => Promise.all([import("@angular/common/locales/km")]),
  kn: () => Promise.all([import("@angular/common/locales/kn")]),
  ko: () => Promise.all([import("@angular/common/locales/ko")]),
  lt: () => Promise.all([import("@angular/common/locales/lt")]),
  lv: () => Promise.all([import("@angular/common/locales/lv")]),
  ml: () => Promise.all([import("@angular/common/locales/ml")]),
  mr: () => Promise.all([import("@angular/common/locales/mr")]),
  my: () => Promise.all([import("@angular/common/locales/my")]),
  nb: () => Promise.all([import("@angular/common/locales/nb")]),
  ne: () => Promise.all([import("@angular/common/locales/ne")]),
  nl: () => Promise.all([import("@angular/common/locales/nl")]),
  nn: () => Promise.all([import("@angular/common/locales/nn")]),
  or: () => Promise.all([import("@angular/common/locales/or")]),
  pl: () => Promise.all([import("@angular/common/locales/pl")]),
  "pt-br": () => Promise.all([import("@angular/common/locales/pt")]),
  "pt-pt": () => Promise.all([import("@angular/common/locales/pt-PT")]),
  ro: () => Promise.all([import("@angular/common/locales/ro")]),
  ru: () => Promise.all([import("@angular/common/locales/ru")]),
  si: () => Promise.all([import("@angular/common/locales/si")]),
  sk: () => Promise.all([import("@angular/common/locales/sk")]),
  sl: () => Promise.all([import("@angular/common/locales/sl")]),
  sr: () => Promise.all([import("@angular/common/locales/sr")]),
  sv: () => Promise.all([import("@angular/common/locales/sv")]),
  ta: () => Promise.all([import("@angular/common/locales/ta")]),
  te: () => Promise.all([import("@angular/common/locales/te")]),
  th: () => Promise.all([import("@angular/common/locales/th")]),
  tr: () => Promise.all([import("@angular/common/locales/tr")]),
  uk: () => Promise.all([import("@angular/common/locales/uk")]),
  vi: () => Promise.all([import("@angular/common/locales/vi")]),
  "zh-cn": () => Promise.all([import("@angular/common/locales/zh-Hans")]),
  "zh-tw": () =>
    Promise.all([
      import("@angular/common/locales/zh-Hant"),
      import("@angular/common/locales/extra/zh-Hant"),
    ]),
};

/**
 * Loads and registers Angular locale data on demand for the active UI locale.
 * English (`en`) is built into `@angular/common` and requires no extra chunk.
 */
export async function registerAngularLocale(locale: string | null | undefined): Promise<void> {
  if (!locale) {
    return;
  }

  const normalized = locale.replace("_", "-").toLowerCase();
  const key = localeLoaders[normalized] ? normalized : normalized.split("-")[0];

  if (registeredLocales.has(key)) {
    return;
  }

  const loader = localeLoaders[key];
  if (!loader) {
    return;
  }

  const [localeMod, extraMod] = await loader();
  if (extraMod) {
    registerLocaleData(localeMod.default, locale, extraMod.default);
  } else {
    registerLocaleData(localeMod.default, locale);
  }
  registeredLocales.add(key);
}
