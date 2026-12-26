import { getLocaleFirstDayOfWeek } from "@angular/common";

import { registerAngularLocale } from "./locales";

describe("registerAngularLocale", () => {
  it("ignores English and nullish locales without throwing", async () => {
    await expect(registerAngularLocale(undefined)).resolves.toBeUndefined();
    await expect(registerAngularLocale("en")).resolves.toBeUndefined();
    await expect(registerAngularLocale("en-US")).resolves.toBeUndefined();
  });

  it("loads and registers non-English locales on demand", async () => {
    await registerAngularLocale("pt-BR");
    expect(getLocaleFirstDayOfWeek("pt-BR")).toBe(0);

    await registerAngularLocale("zh-TW");
    expect(getLocaleFirstDayOfWeek("zh-TW")).toBe(0);
  });
});
