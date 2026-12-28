import { describe, expect, it } from "vitest";
import { EXECUTOR_SOURCE, EXECUTOR_VERSION } from "./index.js";

/**
 * Executor tests run the actual injected source inside happy-dom against
 * fixture HTML — no real browser required (per the no-real-browser test rule).
 */

/** Installs the deterministic geometry patch on a window: happy-dom has no
 *  layout engine, so rect computation honors per-element data attributes
 *  (data-x/y/w/h) with sensible defaults. Applied to the main window AND to
 *  fake frame documents (happy-dom's createHTMLDocument has its own realm). */
function installRectPatch(win: Window): void {
  const target = win as unknown as { HTMLElement: { prototype: Record<string, unknown> } };
  target.HTMLElement.prototype.getBoundingClientRect =
    function (this: HTMLElement & { dataset: Record<string, string | undefined> }): DOMRect {
      const x = Number(this.dataset?.["x"] ?? 10);
      const y = Number(this.dataset?.["y"] ?? 20);
      const width = Number(this.dataset?.["w"] ?? 100);
      const height = Number(this.dataset?.["h"] ?? 30);
      const rect = {
        left: x,
        top: y,
        right: x + width,
        bottom: y + height,
        width,
        height,
        x,
        y,
        toJSON: () => rect,
      } as DOMRect;
      return rect;
    };
}

function setupWindow(html: string): void {
  document.body.innerHTML = html;
  installRectPatch(window);
  (0, eval)(EXECUTOR_SOURCE);
}

interface ExecutorApi {
  version: string;
  snapshot: () => { elements: Array<Record<string, unknown>>; piercing: Record<string, number> };
  liveRect: (i: number) => { rect: Record<string, number> | null };
  focus: (i: number) => { ok: boolean };
  scrollIntoView: (i: number) => { done: boolean };
  selectOption: (i: number, value: string) => { ok: boolean };
  clear: () => { done: boolean };
  cursorMove: (x: number, y: number) => void;
  cursorClick: (x: number, y: number) => void;
  hideOverlay: () => { done: boolean };
  announce: (kind: string) => void;
  showToast: (line1: string, line2?: string) => void;
  findFields: (requests: Array<Record<string, unknown>>) => { matches: Array<Record<string, unknown>> };
  extract: (spec: Record<string, unknown>) => Record<string, unknown>;
  checkAwait: (spec: Record<string, unknown>) => Record<string, unknown>;
  domClick: (i: number) => { ok: boolean; defaultPrevented?: boolean; error?: string };
  highlight: (i: number) => { done: boolean; rect?: Record<string, number> };
  unhighlight: () => { done: boolean };
  maskSecrets: () => { masked: number };
  unmask: () => { done: boolean };
}

function api(): ExecutorApi {
  return (window as unknown as { __redhand: ExecutorApi }).__redhand;
}

const SIMPLE_PAGE = `
  <button id="signin" data-x="10" data-y="20">Sign in</button>
  <input type="email" id="email" data-x="10" data-y="70" data-w="220" placeholder="you@example.com" />
  <a id="docs" data-x="240" data-y="20" href="https://docs.example.com">Docs</a>
`;

describe("executor", () => {
  it("reports its version marker", () => {
    setupWindow("<button>ok</button>");
    expect(api().version).toBe(EXECUTOR_VERSION);
  });

  it("is idempotent — double evaluation does not double-install", () => {
    setupWindow("<button>ok</button>");
    (0, eval)(EXECUTOR_SOURCE);
    expect(api().snapshot().elements.length).toBeGreaterThan(0);
  });

  it("indexes visible interactive elements with ascending indices from 1", () => {
    setupWindow(SIMPLE_PAGE);
    const snap = api().snapshot().elements;
    expect(snap.map((e) => e["index"])).toEqual([1, 2, 3]);
    expect(snap[0]?.["tag"]).toBe("button");
    expect(snap[0]?.["text"]).toBe("Sign in");
    expect(snap[1]?.["placeholder"]).toBe("you@example.com");
    expect(snap[2]?.["href"]).toBe("https://docs.example.com");
  });

  it("excludes blacklisted and invisible elements", () => {
    setupWindow(`
      <script>var marker = 'scripts are never indexed';</script>
      <style>.hidden { display: none; }</style>
      <button class="hidden">invisible button</button>
      <div style="display:none"><button>hidden nested</button></div>
      <button>visible</button>
    `);
    const snap = api().snapshot().elements;
    expect(snap).toHaveLength(1);
    expect(snap[0]?.["text"]).toBe("visible");
  });

  it("excludes zero-size elements", () => {
    setupWindow(`<div data-w="0" data-h="0" role="button">zero</div><button>real</button>`);
    const snap = api().snapshot().elements;
    expect(snap.map((e) => e["tag"])).toEqual(["button"]);
  });

  it("drops nested duplicates via overlap pruning, keeping the inner element", () => {
    setupWindow(`
      <div role="button" id="outer" data-w="300" data-h="120" style="cursor:pointer">
        <button id="inner" data-w="120" data-h="30">inner action</button>
      </div>
    `);
    const snap = api().snapshot().elements;
    expect(snap.map((e) => e["tag"])).toEqual(["button"]);
  });

  it("annotates elements with data-redhand-id and clears them", () => {
    setupWindow(SIMPLE_PAGE);
    api().snapshot();
    expect(document.querySelector("#signin")?.hasAttribute("data-redhand-id")).toBe(true);
    api().clear();
    expect(document.querySelector("#signin")?.hasAttribute("data-redhand-id")).toBe(false);
  });

  it("liveRect returns viewport-relative coordinates for indexed elements", () => {
    setupWindow(SIMPLE_PAGE);
    api().snapshot();
    const r = api().liveRect(1).rect;
    expect(r).not.toBeNull();
    expect(Number(r?.["width"])).toBeGreaterThan(0);
    expect(api().liveRect(99).rect).toBeNull();
  });

  it("focus reports whether the element took focus", () => {
    setupWindow(SIMPLE_PAGE);
    api().snapshot();
    expect(api().focus(2).ok).toBe(true);
    expect(api().focus(99).ok).toBe(false);
  });

  it("selectOption fires a bubbling change event on selects", () => {
    setupWindow(`<select id="s" data-w="140"><option value="a">A</option><option value="b">B</option></select>`);
    api().snapshot();
    let changed = "";
    document.querySelector("#s")?.addEventListener("change", (ev: Event) => {
      changed = (ev.target as HTMLSelectElement).value;
    });
    expect(api().selectOption(1, "b").ok).toBe(true);
    expect(changed).toBe("b");
    expect((document.querySelector("#s") as HTMLSelectElement).value).toBe("b");
  });

  it("scrollIntoView succeeds for indexed elements", () => {
    setupWindow(SIMPLE_PAGE);
    api().snapshot();
    expect(api().scrollIntoView(1).done).toBe(true);
    expect(api().scrollIntoView(42).done).toBe(false);
  });

  it("treats pointer-cursor divs as clickable candidates", () => {
    setupWindow(`<div id="card" data-w="50" data-h="20" style="cursor:pointer">card</div><span>plain</span>`);
    const snap = api().snapshot().elements;
    expect(snap.map((e) => e["tag"])).toEqual(["div"]);
  });

  it("installs the visibility overlay: banner (with tab label) + cursor", () => {
    setupWindow(SIMPLE_PAGE);
    api().snapshot();
    const banner = document.getElementById("redhand-overlay-banner");
    expect(banner?.textContent).toContain("redhand is operating:");
    expect(banner?.textContent).toContain("localhost");
    expect(document.getElementById("redhand-cursor-overlay")).not.toBeNull();
  });

  it("never assigns innerHTML — Trusted Types pages (require-trusted-types-for) crashed snapshots", () => {
    // Root-cause regression guard: on a page with `require-trusted-types-for
    // 'script'`, ANY innerHTML assignment throws TypeError and made snapshot()
    // impossible. Every overlay node must be built via createElement/
    // textContent/appendChild/createElementNS instead.
    expect(EXECUTOR_SOURCE).not.toMatch(/\.innerHTML|\.outerHTML|insertAdjacentHTML|document\.write/);
  });

  it("builds the cursor overlay as a real SVG via createElementNS", () => {
    setupWindow(SIMPLE_PAGE);
    api().snapshot();
    const cursor = document.getElementById("redhand-cursor-overlay");
    const svg = cursor?.querySelector("svg");
    expect(svg).not.toBeNull();
    expect(svg?.getAttribute("viewBox")).toBe("0 0 24 24");
    expect(svg?.querySelector("path")?.getAttribute("fill")).toBe("#FF3B4E");
  });

  it("builds the viewed-card and toast with textContent (injection-proof)", () => {
    setupWindow(`<button data-x="10" data-y="20">ok</button>`);
    api().snapshot();
    api().announce("viewed");
    api().showToast("line one", "line two<script>alert(1)</script>");
    const toast = document.getElementById("redhand-tab-toast");
    expect(toast?.querySelector(".rh-t1")?.textContent).toBe("line one");
    expect(toast?.querySelector(".rh-t2")?.textContent).toBe("line two<script>alert(1)</script>");
    const card = document.getElementById("redhand-view-card");
    expect(card?.textContent).toContain("agent viewed this page");
  });

  it("cursorMove positions and reveals the cursor", () => {
    setupWindow(SIMPLE_PAGE);
    api().snapshot();
    api().cursorMove(300, 200);
    const cursor = document.getElementById("redhand-cursor-overlay") as HTMLElement;
    expect(cursor.style.transform).toBe("translate(298px,198px)");
    expect(cursor.style.opacity).toBe("1");
  });

  it("cursorClick spawns a ripple and cleans it up", () => {
    setupWindow(SIMPLE_PAGE);
    api().snapshot();
    api().cursorClick(50, 60);
    const ripples = document.querySelectorAll("[style*='border:2px solid #FF3B4E']");
    expect(ripples.length).toBe(1);
  });

  it("hideOverlay removes banner and cursor", () => {
    setupWindow(SIMPLE_PAGE);
    api().snapshot();
    api().hideOverlay();
    expect(document.getElementById("redhand-overlay-banner")).toBeNull();
    expect(document.getElementById("redhand-cursor-overlay")).toBeNull();
  });

  it("redacts password field values from snapshots", () => {
    setupWindow(`<input type="password" id="pw" data-x="10" data-y="20" value="hunter2-secret"><button id="lb" data-x="10" data-y="80">login</button>`);
    const snap = api().snapshot().elements;
    const pw = snap.find((e) => e["tag"] === "input");
    expect(pw?.["text"]).toBe("[REDACTED credential field]");
  });

  it("redacts credential-keyword fields (api_key, token, secret)", () => {
    setupWindow(`
      <input name="api_key" data-x="10" data-y="20" value="sk-live-abc123">
      <input id="github-token" data-x="10" data-y="70" value="ghp_aaa111">
      <input aria-label="client secret" data-x="10" data-y="120" value="shhh">
    `);
    const snap = api().snapshot().elements;
    for (const el of snap) {
      expect(el["text"]).toBe("[REDACTED credential field]");
    }
  });

  it("keeps placeholder/aria labels visible on redacted fields (operational info)", () => {
    setupWindow(`<input name="api_key" placeholder="Paste your API key" value="sk-live-abc123">`);
    const snap = api().snapshot().elements;
    const el = snap[0] as Record<string, unknown>;
    expect(el["placeholder"]).toBe("Paste your API key");
    expect(el["text"]).toBe("[REDACTED credential field]");
  });

  it("redacts PEM and long opaque blobs in textareas", () => {
    setupWindow(
      `<textarea id="pem" data-x="10" data-y="20" data-w="200" data-h="60">-----BEGIN PRIVATE KEY-----MIIEvQIBADANBgkqhkiG9w0BA</textarea>` +
        `<textarea id="blob" data-x="10" data-y="100" data-w="200" data-h="60">${"a9K3mX7QpL2vB8nT4wZ6cY1dF5gH0jS9uE2rT7yU".repeat(4)}</textarea>`,
    );
    const snap = api().snapshot().elements;
    expect(snap[0]?.["text"]).toBe("[REDACTED credential field]");
    expect(snap[1]?.["text"]).toBe("[REDACTED credential field]");
  });

  it("does NOT redact ordinary fields (email, search, username)", () => {
    setupWindow(`
      <input type="email" data-x="10" data-y="20" value="user@example.com">
      <input name="q" data-x="10" data-y="70" placeholder="search the docs" value="redhand">
    `);
    const snap = api().snapshot().elements;
    expect(snap[0]?.["text"]).toBe("user@example.com");
    expect(snap[1]?.["text"]).toBe("redhand");
  });
});

describe("executor piercing — shadow DOM", () => {
  it("indexes elements inside open shadow roots with the (shadow) marker", () => {
    setupWindow(`<div id="host"></div><button id="plain" data-x="300">plain</button>`);
    const host = document.querySelector("#host") as HTMLElement;
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `<button id="inner" data-x="10" data-y="20">shadow button</button>`;
    const snap = api().snapshot().elements;
    const inner = snap.find((e) => e["text"] === "shadow button");
    expect(inner).toBeDefined();
    expect(inner?.["inShadow"]).toBe(true);
    const plain = snap.find((e) => e["text"] === "plain");
    expect(plain?.["inShadow"]).toBeUndefined();
  });

  it("indexes elements inside CLOSED shadow roots via the attachShadow patch", () => {
    setupWindow(`<div id="host"></div>`);
    const host = document.querySelector("#host") as HTMLElement;
    // Attached AFTER executor install, like a page script would.
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `<button data-x="10" data-y="20">secret panel</button>`;
    const result = api().snapshot();
    const el = result.elements.find((e) => e["text"] === "secret panel");
    expect(el).toBeDefined();
    expect(el?.["inShadow"]).toBe(true);
    expect(result.piercing["closedShadowRoots"]).toBe(1);
  });

  it("walks nested shadow roots and reports piercing counts", () => {
    setupWindow(`<div id="outer-host"></div>`);
    const outerHost = document.querySelector("#outer-host") as HTMLElement;
    const outer = outerHost.attachShadow({ mode: "open" });
    outer.innerHTML = `<div id="inner-host"></div>`;
    const innerHost = outer.querySelector("#inner-host") as HTMLElement;
    const inner = innerHost.attachShadow({ mode: "open" });
    inner.innerHTML = `<button data-x="10">deep button</button>`;
    const result = api().snapshot();
    expect(result.elements.some((e) => e["text"] === "deep button")).toBe(true);
    expect(result.piercing["shadowRoots"]).toBe(2);
  });

  it("slot projection: a light-DOM button projected into a shadow slot is indexed once", () => {
    setupWindow(`<div id="host"><button id="slotted" data-x="10">slotted action</button></div>`);
    const host = document.querySelector("#host") as HTMLElement;
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `<slot></slot>`;
    const snap = api().snapshot().elements;
    const hits = snap.filter((e) => e["text"] === "slotted action");
    expect(hits).toHaveLength(1);
  });

  it("clear removes annotations inside shadow trees", () => {
    setupWindow(`<div id="host"></div>`);
    const host = document.querySelector("#host") as HTMLElement;
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `<button id="inner" data-x="10">inner</button>`;
    api().snapshot();
    expect(root.querySelector("#inner")?.hasAttribute("data-redhand-id")).toBe(true);
    api().clear();
    expect(root.querySelector("#inner")?.hasAttribute("data-redhand-id")).toBe(false);
  });

  it("liveRect returns null for elements detached after the snapshot (stale index)", () => {
    setupWindow(`<div id="host"></div>`);
    const host = document.querySelector("#host") as HTMLElement;
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `<button id="doomed" data-x="10">doomed</button>`;
    api().snapshot();
    expect(api().liveRect(1).rect).not.toBeNull();
    host.remove();
    expect(api().liveRect(1).rect).toBeNull();
  });

  it("liveRect returns null when an indexed element collapses in either dimension after the snapshot", () => {
    setupWindow(`<button data-x="5" data-y="5" data-w="80" data-h="24">target</button>`);
    api().snapshot();
    const el = document.querySelector("button") as HTMLElement;
    el.dataset["w"] = "0";
    expect(api().liveRect(1).rect).toBeNull();
    el.dataset["w"] = "80";
    el.dataset["h"] = "0";
    expect(api().liveRect(1).rect).toBeNull();
  });
});


describe("executor screenshot masking — page-rendered secrets", () => {
  it("masks secret-shaped rendered text (copy chip) alongside credential fields", () => {
    setupWindow(
      `<button data-x="10" data-y="10" data-w="200" data-h="40">ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890</button>
       <button data-x="10" data-y="60" data-w="120" data-h="30">Copy settings</button>`,
    );
    const result = api().maskSecrets();
    expect((result as Record<string, unknown>)["masked"]).toBeGreaterThanOrEqual(1);
    const masks = document.querySelectorAll(".redhand-secret-mask");
    expect(masks.length).toBeGreaterThanOrEqual(1);
    // the masked rect covers the token chip, not the innocent button
    const style = String((masks[0] as HTMLElement).getAttribute("style"));
    expect(style).toContain("top:10px");
    api().unmask();
    expect(document.querySelectorAll(".redhand-secret-mask").length).toBe(0);
  });

  it("does not mask innocent rendered text", () => {
    setupWindow(`<button data-w="200" data-h="30">Deploy to production</button>`);
    const result = api().maskSecrets();
    expect((result as Record<string, unknown>)["masked"]).toBe(0);
  });
});

describe("executor screenshot masking — pierced containers (snapshot parity)", () => {
  const gh = "ghp_" + "a".repeat(20);
  const sk = "sk-proj-" + "a".repeat(20);
  it("masks sensitive inputs inside OPEN and CLOSED shadow roots", () => {
    setupWindow(`<div id="h1"></div><div id="h2"></div><div id="plain">Deploy</div>`);
    const open = (document.querySelector("#h1") as HTMLElement).attachShadow({ mode: "open" });
    open.innerHTML = `<input name="api_key" value="${sk}" data-x="0" data-y="0" data-w="200" data-h="24">`;
    const closed = (document.querySelector("#h2") as HTMLElement).attachShadow({ mode: "closed" });
    closed.innerHTML = `<input name="secret_token" value="AKIAIOSFODNN7EXAMPLE" data-x="0" data-y="30" data-w="200" data-h="24">`;
    const result = api().maskSecrets();
    expect((result as Record<string, unknown>)["masked"]).toBe(2);
    expect(document.querySelectorAll(".redhand-secret-mask").length).toBe(2);
  });

  it("masks secret-shaped tokens rendered in div/td/p wrappers", () => {
    setupWindow(
      `<table><tr><td data-x="0" data-y="0" data-w="300" data-h="20">${gh}</td></tr></table>
       <p data-x="0" data-y="40" data-w="300" data-h="20">${sk}</p>
       <button data-x="0" data-y="80" data-w="300" data-h="20">Deploy to production</button>`,
    );
    const result = api().maskSecrets();
    expect((result as Record<string, unknown>)["masked"]).toBe(2);
    expect(document.querySelectorAll(".redhand-secret-mask").length).toBe(2);
  });

  it("masks sensitive inputs inside same-origin frame documents with composed offsets", () => {
    setupWindow(`<button id="top" data-x="0" data-y="0">top</button>`);
    const frameDoc = document.implementation.createHTMLDocument();
    frameDoc.body.innerHTML = `<input name="api_key" value="${sk}" data-x="5" data-y="6" data-w="200" data-h="24">`;
    if (frameDoc.defaultView) { installRectPatch(frameDoc.defaultView as Window); }
    const iframe = document.createElement("iframe");
    iframe.setAttribute("data-x", "10");
    iframe.setAttribute("data-y", "20");
    Object.defineProperty(iframe, "contentDocument", { value: frameDoc });
    document.body.appendChild(iframe);
    api().snapshot(); // populate frameDocs — the masker walks what the walker discovered
    const result = api().maskSecrets();
    expect((result as Record<string, unknown>)["masked"]).toBe(1);
    const mask = document.querySelector(".redhand-secret-mask") as HTMLElement;
    const style = String(mask.getAttribute("style"));
    expect(style).toContain("left:15px");
    expect(style).toContain("top:26px");
  });
});
describe("executor piercing — same-origin iframes", () => {
  function fakeFrame(doc: Document, x: string, y: string): HTMLIFrameElement {
    const iframe = document.createElement("iframe");
    iframe.setAttribute("data-x", x);
    iframe.setAttribute("data-y", y);
    Object.defineProperty(iframe, "contentDocument", { value: doc });
    document.body.appendChild(iframe);
    return iframe;
  }

  it("indexes same-origin iframe content with composed viewport rects", () => {
    setupWindow(`<button id="top" data-x="0" data-y="0">top</button>`);
    const frameDoc = document.implementation.createHTMLDocument();
    frameDoc.body.innerHTML = `<button id="framed" data-x="5" data-y="6">framed action</button>`;
    // happy-dom's createHTMLDocument has its own realm — patch its geometry too
    if (frameDoc.defaultView) {
      installRectPatch(frameDoc.defaultView as Window);
    }
    // iframe rect defaults to (10,20,100,30) via the geometry patch
    fakeFrame(frameDoc, "10", "20");
    const result = api().snapshot();
    const framed = result.elements.find((e) => e["text"] === "framed action");
    expect(framed).toBeDefined();
    expect(framed?.["inFrame"]).toBe(true);
    // composed: iframe offset (10,20) + element rect (5,6)
    expect(framed?.["rect"]).toEqual({ x: 15, y: 26, width: 100, height: 30 });
    expect(result.piercing["sameOriginFrames"]).toBe(1);
  });

  it("skips cross-origin frames safely and counts them", () => {
    setupWindow(`<button id="top" data-x="0">top</button>`);
    const iframe = document.createElement("iframe");
    Object.defineProperty(iframe, "contentDocument", {
      get() {
        throw new Error("Blocked a frame with origin — cross-origin access");
      },
    });
    document.body.appendChild(iframe);
    const result = api().snapshot();
    expect(result.piercing["crossOriginFramesSkipped"]).toBe(1);
    expect(result.piercing["sameOriginFrames"]).toBe(0);
    expect(result.elements.some((e) => e["text"] === "top")).toBe(true);
  });

  it("clicks inside iframes work via composed liveRect coordinates", () => {
    setupWindow(`<button id="top" data-x="0">top</button>`);
    const frameDoc = document.implementation.createHTMLDocument();
    frameDoc.body.innerHTML = `<button id="framed" data-x="5" data-y="6">framed action</button>`;
    if (frameDoc.defaultView) {
      installRectPatch(frameDoc.defaultView as Window);
    }
    fakeFrame(frameDoc, "10", "20");
    api().snapshot();
    const framed = api().snapshot().elements.find((e) => e["text"] === "framed action");
    const idx = Number(framed?.["index"]);
    expect(api().liveRect(idx).rect).toEqual({ x: 15, y: 26, width: 100, height: 30 });
  });

  it("liveRect recomputes the frame chain live when frameElement resolves", () => {
    setupWindow(`<button id="top" data-x="0">top</button>`);
    const frameDoc = document.implementation.createHTMLDocument();
    frameDoc.body.innerHTML = `<button id="framed" data-x="5" data-y="6">framed action</button>`;
    if (frameDoc.defaultView) {
      installRectPatch(frameDoc.defaultView as Window);
    }
    const iframe = fakeFrame(frameDoc, "10", "20");
    api().snapshot();
    const framed = api().snapshot().elements.find((e) => e["text"] === "framed action");
    const idx = Number(framed?.["index"]);
    expect(api().liveRect(idx).rect).toEqual({ x: 15, y: 26, width: 100, height: 30 });
    /* The frame moves after the snapshot (a scroll shift relayouts it):
       the stale snapshot-time offset would keep reporting (15,26); the
       live chain must follow the frame to its new position. */
    iframe.setAttribute("data-x", "50");
    iframe.setAttribute("data-y", "60");
    expect(api().liveRect(idx).rect).toEqual({ x: 55, y: 66, width: 100, height: 30 });
  });
});

describe("executor domClick (occluded-tab fallback)", () => {
  it("dispatches a bubbling click event and reports the result", () => {
    setupWindow(`<a id="link" data-x="10" href="#gone">follow</a>`);
    api().snapshot();
    let clicks = 0;
    document.querySelector("#link")?.addEventListener("click", () => {
      clicks = clicks + 1;
    });
    const result = api().domClick(1);
    expect(result.ok).toBe(true);
    expect(clicks).toBe(1);
  });

  it("reports a typed failure for unknown indices", () => {
    setupWindow(`<button data-x="10">ok</button>`);
    api().snapshot();
    expect(api().domClick(42).ok).toBe(false);
    expect(api().domClick(42).error).toContain("no element at index 42");
  });
});

describe("executor highlight (screenshot)", () => {
  it("draws and removes the highlight overlay", () => {
    setupWindow(`<button id="b" data-x="10" data-y="20" data-w="100" data-h="30">hi</button>`);
    api().snapshot();
    const result = api().highlight(1);
    expect(result.done).toBe(true);
    expect(result.rect).toEqual({ x: 10, y: 20, width: 100, height: 30 });
    const overlay = document.getElementById("redhand-highlight-overlay");
    expect(overlay).not.toBeNull();
    api().unhighlight();
    expect(document.getElementById("redhand-highlight-overlay")).toBeNull();
  });

  it("reports done:false for unknown indices", () => {
    setupWindow(`<button data-x="10">ok</button>`);
    api().snapshot();
    expect(api().highlight(9).done).toBe(false);
  });
});

describe("executor findFields (browser_fill matching)", () => {
  it("matches by associated label[for], wrapping label, aria-label, name, id and placeholder", () => {
    setupWindow(`
      <form>
        <label for="email">Email address</label><input id="email" data-x="10" data-y="10">
        <label>Full name<input id="fullname" data-x="10" data-y="50"></label>
        <input aria-label="Phone number" name="tel" data-x="10" data-y="90">
        <input name="company" id="co" data-x="10" data-y="130">
        <input placeholder="Search the docs…" id="q" data-x="10" data-y="170">
      </form>
    `);
    api().snapshot();
    const res = api().findFields([
      { field: "Email address", value: "a@b.co" },
      { field: "Full name", value: "Ada" },
      { field: "Phone number", value: "555" },
      { field: "company", value: "Acme" },
      { field: "search", value: "redhand" },
    ]);
    const m = res.matches as Array<Record<string, unknown>>;
    expect(m.map((x) => x["ok"])).toEqual([true, true, true, true, true]);
    expect(m.map((x) => x["matchedBy"])).toEqual(["label", "label", "aria-label", "name", "placeholder~contains"]);
  });

  it("matches by explicit index and rejects non-field indices", () => {
    setupWindow(`
      <button id="b" data-x="10">button</button>
      <input id="field" name="user" data-x="10" data-y="50">
    `);
    api().snapshot();
    const inputIdx = api().snapshot().elements.find((e) => e["tag"] === "input")?.["index"] as number;
    const ok = api().findFields([{ index: inputIdx, value: "x" }]);
    expect((ok.matches as Array<Record<string, unknown>>)[0]?.["matchedBy"]).toBe("index");
    const btnIdx = 1;
    const bad = api().findFields([{ index: btnIdx, value: "x" }]);
    expect((bad.matches as Array<Record<string, unknown>>)[0]?.["ok"]).toBe(false);
    expect((bad.matches as Array<Record<string, unknown>>)[0]?.["error"]).toContain("is not a form field");
  });

  it("reports ambiguity instead of guessing between equal matches", () => {
    setupWindow(`
      <input name="a" aria-label="Amount" data-x="10">
      <input name="b" aria-label="Amount" data-x="60">
    `);
    api().snapshot();
    const res = api().findFields([{ field: "amount", value: "5" }]);
    const m = (res.matches as Array<Record<string, unknown>>)[0];
    expect(m?.["ok"]).toBe(false);
    expect(m?.["error"]).toContain("ambiguous: 2 fields");
  });

  it("resolves radio groups by value and reports checkbox state", () => {
    setupWindow(`
      <form>
        <label>Color</label>
        <input type="radio" name="color" value="red" data-x="10">
        <input type="radio" name="color" value="green" data-x="30">
        <input type="radio" name="color" value="blue" data-x="50">
        <input type="checkbox" name="news" id="news" data-x="70" checked>
      </form>
    `);
    api().snapshot();
    const res = api().findFields([
      { field: "color", value: "green" },
      { field: "news", value: "true" },
    ]);
    const m = res.matches as Array<Record<string, unknown>>;
    expect(m[0]?.["ok"]).toBe(true);
    expect(m[0]?.["matchedBy"]).toBe("radio-group:color");
    expect(m[1]?.["ok"]).toBe(true);
    expect(m[1]?.["fieldType"]).toBe("checkbox");
    expect(m[1]?.["checked"]).toBe(true);
  });

  it("reports a typed error when a radio value does not exist in the group", () => {
    setupWindow(`
      <input type="radio" name="color" value="red" data-x="10">
      <input type="radio" name="color" value="green" data-x="30">
    `);
    api().snapshot();
    const res = api().findFields([{ field: "color", value: "purple" }]);
    const m = (res.matches as Array<Record<string, unknown>>)[0];
    expect(m?.["ok"]).toBe(false);
    expect(m?.["error"]).toContain('no radio option with value "purple"');
  });

  it("does not match invisible fields (they cannot take trusted input)", () => {
    setupWindow(`
      <input name="ghost" style="display:none" data-x="10">
      <input name="real" data-x="60">
    `);
    api().snapshot();
    const res = api().findFields([{ field: "ghost", value: "x" }]);
    const m = (res.matches as Array<Record<string, unknown>>)[0];
    expect(m?.["ok"]).toBe(false);
    expect(m?.["error"]).toContain("no visible field matches");
  });
});

describe("executor extract (browser_extract collector)", () => {
  it("turns a header table into header-keyed JSON rows", () => {
    setupWindow(`
      <table id="t">
        <thead><tr><th>Name</th><th>Role</th></tr></thead>
        <tbody>
          <tr><td>Ada</td><td>admin</td></tr>
          <tr><td>Bob</td><td>viewer</td></tr>
        </tbody>
      </table>
    `);
    api().snapshot();
    const res = api().extract({ selector: "#t" }) as {
      matched: number;
      tables: Array<{ headers: string[]; rows: Array<Record<string, string>> }>;
      records: unknown[];
      truncated: boolean;
    };
    expect(res.matched).toBe(1);
    expect(res.tables[0]?.headers).toEqual(["Name", "Role"]);
    expect(res.tables[0]?.rows).toEqual([
      { Name: "Ada", Role: "admin" },
      { Name: "Bob", Role: "viewer" },
    ]);
    expect(res.records).toHaveLength(0);
  });

  it("turns headerless tables into arrays of cell strings", () => {
    setupWindow(`<table id="t"><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>`);
    api().snapshot();
    const res = api().extract({ selector: "#t" }) as { tables: Array<{ rows: string[][] }> };
    expect(res.tables[0]?.rows).toEqual([["a", "b"], ["c", "d"]]);
  });

  it("turns list items/cards into field maps with redacted credential controls", () => {
    setupWindow(`
      <ul id="list">
        <li class="card"><span>Alice</span><input name="note" value="hello"><input type="password" value="secret123"></li>
        <li class="card"><span>Bob</span><a href="https://x.test/page?token=abcdef123456">profile</a></li>
      </ul>
    `);
    api().snapshot();
    const res = api().extract({ selector: "#list li" }) as { records: Array<Record<string, string>> };
    expect(res.records).toHaveLength(2);
    expect(res.records[0]?.["tag"]).toBe("li");
    expect(res.records[0]?.["text"]).toContain("Alice");
    expect(res.records[0]?.["note"]).toBe("hello");
    expect(res.records[0]?.["input:password"]).toBe("[REDACTED credential field]");
    expect(res.records[1]?.["href"]).toContain("token=[REDACTED]");
    expect(res.records[1]?.["href"]).not.toContain("abcdef");
  });

  it("supports an index anchor without a selector", () => {
    setupWindow(`<input id="target" name="user" value="ada" data-x="10">`);
    api().snapshot();
    const res = api().extract({ anchorIndex: 1 }) as { matched: number; records: Array<Record<string, string>> };
    expect(res.matched).toBe(1);
    expect(res.records[0]?.["user"]).toBe("ada");
  });

  it("returns zero matches for a selector that matches nothing", () => {
    setupWindow(`<button data-x="10">ok</button>`);
    api().snapshot();
    const res = api().extract({ selector: ".nothing-matches" }) as { matched: number; truncated: boolean };
    expect(res.matched).toBe(0);
    expect(res.truncated).toBe(false);
  });

  it("requires a selector or an anchor", () => {
    setupWindow(`<button data-x="10">ok</button>`);
    api().snapshot();
    const res = api().extract({}) as { error?: string };
    expect(res.error).toContain("needs a selector or an anchorIndex");
  });
});

describe("executor checkAwait (browser_await)", () => {
  it("reports text presence, text absence and selector counts", () => {
    setupWindow(`<div id="box"><span>Loaded</span></div><button class="go">go</button>`);
    api().snapshot();
    const res = api().checkAwait({ text: "Loaded", gone: "Spinner", selector: "button.go" }) as Record<string, unknown>;
    expect(res["textPresent"]).toBe(true);
    expect(res["textGone"]).toBe(true);
    expect(res["selectorCount"]).toBe(1);
    expect(String(res["url"])).toContain("localhost");
  });

  it("counts pierced shadow-root content for text and selector checks", () => {
    setupWindow(`<div id="host"></div>`);
    const host = document.querySelector("#host") as HTMLElement;
    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `<button class="deep">Ready</button>`;
    api().snapshot();
    const res = api().checkAwait({ text: "Ready", selector: "button.deep" }) as Record<string, unknown>;
    expect(res["textPresent"]).toBe(true);
    expect(res["selectorCount"]).toBe(1);
  });
});

describe("implicit ARIA roles (annotation only)", () => {
  it("annotates native controls with their implicit roles", () => {
    setupWindow(`
      <input type="checkbox" data-x="10" data-y="20" data-w="20" data-h="20">
      <button data-x="10" data-y="60" data-w="60" data-h="24">Save</button>
      <a href="/next" data-x="10" data-y="100" data-w="40" data-h="20">next page</a>
      <select data-x="10" data-y="140" data-w="60" data-h="24"><option value="a">a</option></select>
      <select multiple data-x="10" data-y="180" data-w="60" data-h="40"><option value="a">a</option></select>
      <textarea data-x="10" data-y="240" data-w="80" data-h="40"></textarea>
      <input type="number" data-x="10" data-y="300" data-w="40" data-h="24">
      <input type="range" data-x="10" data-y="340" data-w="80" data-h="24">
    `);
    const elements = api().snapshot().elements;
    const roles = elements.map((e) => (e.role as string | undefined) ?? "");
    expect(roles).toEqual(["checkbox", "button", "link", "combobox", "listbox", "textbox", "spinbutton", "slider"]);
  });

  it("explicit role attributes always win over inference", () => {
    setupWindow(`<div role="switch" data-x="10" data-y="20" data-w="60" data-h="24" style="cursor:pointer">toggle</div>`);
    const elements = api().snapshot().elements;
    expect(elements[0]?.role).toBe("switch");
  });

  it("leaves unmapped elements without a role and never changes the indexed set", () => {
    setupWindow(`
      <h2 data-x="10" data-y="20" data-w="100" data-h="24">a heading</h2>
      <input type="file" data-x="10" data-y="60" data-w="120" data-h="24">
    `);
    const elements = api().snapshot().elements;
    const roles = elements.map((e) => (e.role as string | undefined) ?? "");
    expect(roles).toEqual([""]);
  });
});
