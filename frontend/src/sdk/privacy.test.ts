import { describe, expect, it } from "vitest";
import {
  isSensitiveElement,
  redactErrorText,
  sanitizeReplayEvent,
  safePageUrl,
  shouldExcludePage,
} from "./privacy";

describe("replay privacy rules", () => {
  it("blocks password, payment, and marked elements from custom tracking", () => {
    document.body.innerHTML = `
      <input type="password" />
      <input autocomplete="cc-number" />
      <button data-brightcone-block>Private</button>
      <span data-brightcone-mask>Masked</span>
    `;
    const elements = [...document.body.children];

    expect(isSensitiveElement(elements[0])).toBe(true);
    expect(isSensitiveElement(elements[1])).toBe(true);
    expect(isSensitiveElement(elements[2])).toBe(true);
    expect(isSensitiveElement(elements[3])).toBe(true);
  });

  it("omits query and fragment data and supports excluded path prefixes", () => {
    expect(safePageUrl("https://example.com/account?id=private#profile")).toBe(
      "https://example.com/account",
    );
    expect(shouldExcludePage("https://example.com/account/private", ["/account"])).toBe(
      true,
    );
    expect(shouldExcludePage("https://example.com/shop", ["/account"])).toBe(false);
  });

  it("redacts email addresses and URL query values from error messages", () => {
    expect(redactErrorText("Failed for user@example.com at https://example.com/?token=abc"))
      .toBe("Failed for [redacted-email] at https://example.com/");
  });

  it("strips query strings from rrweb URL attributes", () => {
    expect(sanitizeReplayEvent({
      data: { href: "https://example.com/profile?token=private" },
      payload: { attributes: { src: "https://cdn.example.com/image?secret=private" } },
    })).toEqual({
      data: { href: "https://example.com/profile" },
      payload: { attributes: { src: "https://cdn.example.com/image" } },
    });
  });
});
