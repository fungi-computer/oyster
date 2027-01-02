import { describe, expect, it } from "vitest";
import { CLOUD_BROWSER_DESCRIPTIONS } from "../../src/browser/index.js";

describe("cloudBrowser tool descriptions", () => {
  it("discloses ordinary page text after field removal as well as addresses and captures", () => {
    expect(CLOUD_BROWSER_DESCRIPTIONS.handoff).toContain(
      "After Done, text the person typed can still become visible: in page addresses, in screenshots or PDFs, and in page text once its field is gone.",
    );
    expect(CLOUD_BROWSER_DESCRIPTIONS.handoff).toContain(
      "Two tabs signed in as the initiating member are both admitted.",
    );
  });

  it("names the module and every operation", () => {
    expect(Object.keys(CLOUD_BROWSER_DESCRIPTIONS)).toEqual([
      "module",
      "markdown",
      "links",
      "scrape",
      "extract",
      "open",
      "navigate",
      "snapshot",
      "click",
      "type",
      "press",
      "scroll",
      "screenshot",
      "pdf",
      "handoff",
      "close",
    ]);
  });

  it.each(Object.entries(CLOUD_BROWSER_DESCRIPTIONS))(
    "keeps %s under 1000 characters",
    (_name, text) => {
      expect(text.length).toBeGreaterThan(0);
      expect(text.length).toBeLessThan(1000);
    },
  );
});
