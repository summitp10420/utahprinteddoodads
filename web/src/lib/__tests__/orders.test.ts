import { afterEach, describe, expect, test, vi } from "vitest";
import { isTestAddress, orderToken, orderUrl, sendEmail, stripe, verifyOrderToken } from "../orders";

afterEach(() => vi.unstubAllEnvs());

describe("signed order links", () => {
  test("token verifies only for its own order", () => {
    vi.stubEnv("ORDER_LINK_SECRET", "test-secret-0123456789abcdef");
    const id = "11111111-1111-4111-8111-111111111111";
    const t = orderToken(id);
    expect(t).toHaveLength(32);
    expect(verifyOrderToken(id, t)).toBe(true);
    expect(verifyOrderToken("22222222-2222-4222-8222-222222222222", t)).toBe(false);
    expect(verifyOrderToken(id, t.slice(0, -1) + (t.endsWith("A") ? "B" : "A"))).toBe(false);
    expect(verifyOrderToken(id, undefined)).toBe(false);
  });

  test("a different secret invalidates old links", () => {
    vi.stubEnv("ORDER_LINK_SECRET", "secret-one-0123456789abcdef");
    const t = orderToken("o1");
    vi.stubEnv("ORDER_LINK_SECRET", "secret-two-0123456789abcdef");
    expect(verifyOrderToken("o1", t)).toBe(false);
  });

  test("links use NEXT_PUBLIC_SITE_URL", () => {
    vi.stubEnv("ORDER_LINK_SECRET", "test-secret-0123456789abcdef");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://example.test/");
    expect(orderUrl("o1")).toMatch(/^https:\/\/example\.test\/orders\/o1\?t=/);
  });

  test("missing secret is an error, not an unsigned link", () => {
    vi.stubEnv("ORDER_LINK_SECRET", "");
    expect(() => orderToken("o1")).toThrow(/ORDER_LINK_SECRET/);
  });
});

describe("stripe guard", () => {
  test("refuses live keys in the POC", () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_abc");
    expect(() => stripe()).toThrow(/test-mode/);
  });
  test("refuses an unset key", () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "replace-me");
    expect(() => stripe()).toThrow(/set up yet/);
  });
});

describe("email", () => {
  test("skips (returns false) when SMTP isn't configured", async () => {
    vi.stubEnv("SMTP_HOST", "smtp.gmail.com");
    vi.stubEnv("SMTP_USER", "replace-me");
    vi.stubEnv("SMTP_PASSWORD", "replace-me");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await sendEmail("someone@customer-domain.co", "hi", "body")).toBe(false);
    expect(warn).toHaveBeenCalled();
  });
});

describe("test-address guard", () => {
  test("reserved test domains are never emailed", async () => {
    for (const e of ["a@example.com", "b@sub.example.org", "c@shop.test", "d@x.invalid", "e@example.net"]) {
      expect(isTestAddress(e)).toBe(true);
    }
    for (const e of ["a@gmail.com", "b@example-shop.com", "c@notexample.com", "d@yahoo.com", null]) {
      expect(isTestAddress(e)).toBe(false);
    }
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    expect(await sendEmail("e2e@example.com", "x", "y")).toBe(false);
    expect(info).toHaveBeenCalled();
  });
});
