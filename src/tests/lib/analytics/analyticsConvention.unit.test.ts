import { describe, expect, expectTypeOf, it } from "vitest";

import * as analyticsConvention from "@/lib/analytics/analyticsConvention";
import {
  ANALYTICS_EVENTS,
  ANALYTICS_PLATFORMS,
  type AnalyticsCapture,
  type AnalyticsEventName,
  type AnalyticsEventProperties,
  type AnalyticsGlobalProperties,
  FORBIDDEN_PROPERTY_KEYS,
} from "@/lib/analytics/analyticsConvention";

const serverProperties = {
  app_environment: "production",
  app_platform: "server",
  app_name: "server-template",
  app_version: "1.0.0",
  is_internal: false,
} satisfies AnalyticsGlobalProperties;

describe("analyticsConvention: valores literais (iguais nos três templates)", () => {
  it("exporta em runtime só as três constantes", () => {
    expect(Object.keys(analyticsConvention).sort()).toEqual([
      "ANALYTICS_EVENTS",
      "ANALYTICS_PLATFORMS",
      "FORBIDDEN_PROPERTY_KEYS",
    ]);
  });

  it("ANALYTICS_EVENTS tem exatamente os quatro eventos, nenhum com `$`", () => {
    expect(ANALYTICS_EVENTS).toStrictEqual({
      USER_SIGNED_IN: "user_signed_in",
      USER_SIGNED_OUT: "user_signed_out",
      USER_REGISTERED: "user_registered",
      JOB_EXECUTED: "job_executed",
    });
    expect(Object.values(ANALYTICS_EVENTS).some((event) => event.startsWith("$"))).toBe(false);
  });

  it("ANALYTICS_PLATFORMS tem exatamente server, web e mobile", () => {
    expect(ANALYTICS_PLATFORMS).toStrictEqual(["server", "web", "mobile"]);
  });

  it("FORBIDDEN_PROPERTY_KEYS tem exatamente as seis chaves, nesta ordem", () => {
    expect(FORBIDDEN_PROPERTY_KEYS).toStrictEqual(["password", "token", "authorization", "cpf", "cnpj", "email"]);
  });
});

describe("analyticsConvention: tipos (conferidos pelo compilador)", () => {
  it("o nome do evento é a união dos quatro valores", () => {
    expectTypeOf<AnalyticsEventName>().toEqualTypeOf<
      "user_signed_in" | "user_signed_out" | "user_registered" | "job_executed"
    >();
  });

  it("as globais são exatamente as seis, com company_id opcional e app_platform restrito à lista", () => {
    expectTypeOf<keyof AnalyticsGlobalProperties>().toEqualTypeOf<
      "app_environment" | "app_platform" | "app_name" | "app_version" | "company_id" | "is_internal"
    >();
    expectTypeOf<AnalyticsGlobalProperties["app_platform"]>().toEqualTypeOf<"server" | "web" | "mobile">();
    expectTypeOf<AnalyticsGlobalProperties["company_id"]>().toEqualTypeOf<string | undefined>();

    const withCompany = { ...serverProperties, company_id: "empresa" } satisfies AnalyticsGlobalProperties;
    // @ts-expect-error company_id nunca é `null`: sem empresa, o campo é omitido
    const nullCompany: AnalyticsGlobalProperties = { ...serverProperties, company_id: null };
    // @ts-expect-error app_platform fora de ANALYTICS_PLATFORMS não compila
    const desktop: AnalyticsGlobalProperties = { ...serverProperties, app_platform: "desktop" };
    // @ts-expect-error as outras cinco globais são obrigatórias
    const withoutVersion: AnalyticsGlobalProperties = {
      app_environment: "test",
      app_platform: "server",
      app_name: "x",
      is_internal: true,
    };

    expect(withCompany.company_id).toBe("empresa");
    expect([nullCompany, desktop, withoutVersion]).toHaveLength(3);
  });

  it("cada evento aceita as globais e recusa chave proibida, inclusive por spread", () => {
    const signedIn: AnalyticsEventProperties["user_signed_in"] = serverProperties;
    const leakedEmail = { ...serverProperties, email: "ana@example.com" };
    const withEmail: AnalyticsEventProperties["user_registered"] = {
      ...serverProperties,
      // @ts-expect-error `email` é chave proibida
      email: "ana@example.com",
    };
    const withToken: AnalyticsEventProperties["user_signed_in"] = {
      ...serverProperties,
      // @ts-expect-error `token` é chave proibida
      token: "jwt",
    };
    // @ts-expect-error chave proibida vinda por spread também não compila
    const spreadEmail: AnalyticsEventProperties["user_signed_out"] = leakedEmail;

    expect(signedIn.app_platform).toBe("server");
    expect([withEmail, withToken, spreadEmail]).toHaveLength(3);
  });

  it("o payload de captura aceita só evento da lista", () => {
    const capture: AnalyticsCapture<"job_executed"> = {
      distinctId: "usuario",
      event: ANALYTICS_EVENTS.JOB_EXECUTED,
      properties: serverProperties,
    };
    const anyEvent: AnalyticsCapture = {
      distinctId: "usuario",
      event: "user_signed_out",
      properties: serverProperties,
    };
    const pageview: AnalyticsCapture = {
      distinctId: "usuario",
      // @ts-expect-error evento do PostHog (`$pageview`) não está na lista
      event: "$pageview",
      properties: serverProperties,
    };
    const unknownEvent: AnalyticsCapture = {
      distinctId: "usuario",
      // @ts-expect-error nome fora da lista não compila
      event: "user_deleted",
      properties: serverProperties,
    };

    expect(capture.event).toBe("job_executed");
    expect(anyEvent.event).toBe("user_signed_out");
    expect([pageview, unknownEvent]).toHaveLength(2);
  });
});
