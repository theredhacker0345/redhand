import { beforeEach, describe, expect, it } from "vitest";
import { EXECUTOR_SOURCE } from "./index.js";

/**
 * Tests for the upload-support and fuzzy-resolution executor APIs added for
 * browser_upload and browser_act (markUpload, fireChange, resolveElement).
 * Same harness as index.test.ts: EXECUTOR_SOURCE inside happy-dom.
 */

/** Deterministic geometry patch (happy-dom has no layout engine). */
function installRectPatch(win: Window): void {
  const target = win as unknown as { HTMLElement: { prototype: Record<string, unknown> } };
  target.HTMLElement.prototype.getBoundingClientRect =
    function (this: HTMLElement & { dataset: Record<string, string | undefined> }): DOMRect {
      const x = Number(this.dataset?.["x"] ?? 10);
      const y = Number(this.dataset?.["y"] ?? 20);
      const width = Number(this.dataset?.["w"] ?? 100);
      const height = Number(this.dataset?.["h"] ?? 30);
      const rect = { left: x, top: y, right: x + width, bottom: y + height, width, height, x, y, toJSON: () => rect } as DOMRect;
      return rect;
    };
}

function setupWindow(html: string): void {
  document.body.innerHTML = html;
  installRectPatch(window);
  (0, eval)(EXECUTOR_SOURCE);
}

interface ExecutorApi {
  snapshot: () => { elements: Array<Record<string, unknown>> };
  markUpload: (i: number) => { ok: boolean; isFile?: boolean; error?: string };
  fireChange: (i: number) => { ok: boolean };
  resolveElement: (q: { text: string }) => { matches: Array<{ index: number; tag: string; text?: string; ariaLabel?: string; score: number }> };
}

function api(): ExecutorApi {
  return (window as unknown as { __redhand: ExecutorApi }).__redhand;
}

const PAGE = `
  <button id="signin" data-x="10" data-y="20">Sign in</button>
  <input type="file" id="cv" data-x="10" data-y="70" data-w="220" />
  <input type="email" id="email" data-x="10" data-y="120" data-w="220" placeholder="you@example.com" />
  <a id="docs" data-x="10" data-y="170" href="https://docs.example.com">Read the docs</a>
`;

describe("executor markUpload / fireChange", () => {
  beforeEach(() => {
    setupWindow(PAGE);
  });

  it("flags a file input for CDP upload", () => {
    api().snapshot();
    const marked = api().markUpload(2);
    expect(marked.ok).toBe(true);
    expect(marked.isFile).toBe(true);
    const input = document.getElementById("cv") as HTMLInputElement;
    expect(input.getAttribute("data-redhand-id")).toBe("2");
  });

  it("rejects non-file elements with a typed error", () => {
    api().snapshot();
    const marked = api().markUpload(1);
    expect(marked.ok).toBe(false);
    expect(marked.error).toContain("not a file input");
  });

  it("rejects unknown indexes", () => {
    api().snapshot();
    expect(api().markUpload(99).ok).toBe(false);
  });

  it("fires bubbling input and change events", () => {
    api().snapshot();
    const input = document.getElementById("cv") as HTMLInputElement;
    let changes = 0;
    let inputs = 0;
    input.addEventListener("change", () => {
      changes += 1;
    });
    input.addEventListener("input", () => {
      inputs += 1;
    });
    expect(api().fireChange(2).ok).toBe(true);
    expect(changes).toBe(1);
    expect(inputs).toBe(1);
  });
});

describe("executor resolveElement", () => {
  beforeEach(() => {
    setupWindow(PAGE);
  });

  it("ranks exact visible-text matches highest", () => {
    api().snapshot();
    const result = api().resolveElement({ text: "Sign in" });
    expect(result.matches.length).toBeGreaterThan(0);
    expect(result.matches[0]?.index).toBe(1);
    expect(result.matches[0]?.score).toBe(100);
  });

  it("matches aria-labels and substrings", () => {
    api().snapshot();
    const aria = api().resolveElement({ text: "you@example.com" });
    expect(aria.matches[0]?.index).toBe(3);
    const partial = api().resolveElement({ text: "the docs" });
    expect(partial.matches[0]?.index).toBe(4);
    expect(partial.matches[0]?.score).toBeLessThan(80);
  });

  it("returns nothing for a query that matches nothing", () => {
    api().snapshot();
    expect(api().resolveElement({ text: "zzz-nothing" }).matches).toHaveLength(0);
  });
});
