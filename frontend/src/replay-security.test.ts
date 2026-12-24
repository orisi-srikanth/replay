import type { eventWithTime } from "rrweb";
import { describe, expect, it } from "vitest";
import {
  REPLAY_IFRAME_CSP,
  applyIframeDocumentHardening,
  sanitizePlaybackEvents,
  verifyAndHardenReplayIframe,
} from "./utils/replay-security";

describe("replay iframe security isolation", () => {
  it("strips scripts, event handlers, forbidden tags, and javascript URLs while preserving CSS", () => {
    const events = sanitizePlaybackEvents([
      {
        type: 2,
        timestamp: 1000,
        data: {
          node: {
            type: 0,
            id: 1,
            childNodes: [
              {
                type: 2,
                id: 2,
                tagName: "head",
                childNodes: [
                  { type: 2, id: 3, tagName: "style", childNodes: [{ type: 3, id: 4, textContent: "body{color:red}" }] },
                  { type: 2, id: 5, tagName: "script", childNodes: [{ type: 3, id: 6, textContent: "alert(1)" }] },
                  { type: 2, id: 7, tagName: "meta", attributes: { "http-equiv": "refresh", content: "0;url=https://evil.example" } },
                  { type: 2, id: 8, tagName: "base", attributes: { href: "https://evil.example/" } },
                ],
              },
              {
                type: 2,
                id: 9,
                tagName: "body",
                childNodes: [
                  {
                    type: 2,
                    id: 10,
                    tagName: "a",
                    attributes: { href: "javascript:top.location='https://evil.example'", onclick: "stealCookies()" },
                  },
                  {
                    type: 2,
                    id: 11,
                    tagName: "iframe",
                    attributes: { src: "https://evil.example", srcdoc: "<script>alert(1)</script>" },
                  },
                ],
              },
            ],
          },
        },
      } as unknown as eventWithTime,
    ]);

    const node = (events[0].data as { node: { childNodes: Array<{ childNodes: Array<Record<string, unknown>> }> } }).node;
    expect(node.childNodes[0].childNodes.map((n) => n.tagName)).toEqual(["style"]);
    expect(node.childNodes[1].childNodes[0].attributes).toEqual({ href: "#blocked-url" });
    expect(node.childNodes[1].childNodes[1].attributes).toEqual({});
  });

  it("enforces strict allow-same-origin sandbox, no-referrer, CSP meta, and graceful asset errors", () => {
    const container = document.createElement("div");
    const wrapper = document.createElement("div");
    wrapper.className = "replayer-wrapper";
    const badIframe = document.createElement("iframe");
    badIframe.setAttribute("sandbox", "allow-same-origin allow-scripts");
    wrapper.appendChild(badIframe);
    container.appendChild(wrapper);

    expect(verifyAndHardenReplayIframe(container)).toBe(false);

    badIframe.setAttribute("sandbox", "allow-same-origin");
    expect(verifyAndHardenReplayIframe(container)).toBe(true);
    expect(badIframe.getAttribute("referrerpolicy")).toBe("no-referrer");

    document.body.appendChild(container);
    const doc = badIframe.contentDocument!;
    doc.open();
    doc.write('<html><head></head><body><img id="broken-img" src="https://example.invalid/missing.png" /></body></html>');
    doc.close();

    applyIframeDocumentHardening(container);
    const cspMeta = doc.querySelector('meta[http-equiv="Content-Security-Policy"]');
    expect(cspMeta?.getAttribute("content")).toBe(REPLAY_IFRAME_CSP);
    expect(REPLAY_IFRAME_CSP).toContain("script-src 'none'");
    expect(REPLAY_IFRAME_CSP).toContain("form-action 'none'");
    expect(REPLAY_IFRAME_CSP).toContain("frame-src 'none'");

    const img = doc.querySelector<HTMLImageElement>("#broken-img")!;
    img.dispatchEvent(new Event("error"));
    expect(img.dataset.assetUnavailable).toBe("true");
    container.remove();
  });
});
