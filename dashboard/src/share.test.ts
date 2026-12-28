import { describe, test, expect, vi } from "vitest";
import { TOKEN_RE, newToken, parseShareRoute, shareUrl, expiresAtIso, EXPIRY_OPTIONS } from "./share";

describe("parseShareRoute", () => {
  test("valid token route", () => {
    expect(parseShareRoute("#/s/deadbeefdeadbeefdeadbeefdeadbeef")).toBe("deadbeefdeadbeefdeadbeefdeadbeef");
  });
  test("wrong length -> null", () => expect(parseShareRoute("#/s/abc")).toBe(null));
  test("uppercase -> null", () => expect(parseShareRoute("#/s/DEADBEEFDEADBEEFDEADBEEFDEADBEEF")).toBe(null));
  test("other hash -> null", () => expect(parseShareRoute("#/other")).toBe(null));
  test("empty hash -> null", () => expect(parseShareRoute("")).toBe(null));
});

describe("newToken", () => {
  test("matches TOKEN_RE", () => expect(newToken()).toMatch(TOKEN_RE));
  test("two calls differ", () => expect(newToken()).not.toBe(newToken()));
});

describe("expiresAtIso", () => {
  test("null stays null (no expiry)", () => expect(expiresAtIso(null)).toBe(null));
  test("offset from fixed now", () => expect(expiresAtIso(3_600_000, 0)).toBe("1970-01-01T01:00:00.000Z"));
});

describe("EXPIRY_OPTIONS", () => {
  test("five options, last is never", () => {
    expect(EXPIRY_OPTIONS.length).toBe(5);
    expect(EXPIRY_OPTIONS[4].ms).toBe(null);
  });
});

describe("shareUrl", () => {
  test("builds hash route on current origin", () => {
    vi.stubGlobal("location", { origin: "https://history.nokrit.com", pathname: "/" });
    expect(shareUrl("deadbeefdeadbeefdeadbeefdeadbeef")).toBe("https://history.nokrit.com/#/s/deadbeefdeadbeefdeadbeefdeadbeef");
    vi.unstubAllGlobals();
  });
});
