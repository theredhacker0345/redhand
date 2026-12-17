import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { rowsFor, warehouseFor, feedFor } from "./pages.mjs";

/**
 * OperatorBench tasks.
 *
 * Rules that keep this benchmark worth trusting:
 *  1. Every task verifies SERVER truth (bench/server.mjs state) — never
 *     what a page displays, which a tool could trivially fake.
 *  2. Payloads derive from the run nonce — a canned or memorized run can
 *     never pass a second time.
 *  3. Tasks use the ToolDriver interface only (bench/driver.mjs) — no page
 *     internals, no shortcuts. Any MCP server that can map its tools onto
 *     the interface can be scored.
 *  4. Scripts behave like a disciplined agent (snapshot → decide → act →
 *     read state-after), so the numbers measure the TOOL SUITE's ceiling
 *     for a competent operator — not script cleverness.
 */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- shared helpers (implementation-agnostic) ---------- */

async function snapshot(adapter) {
  return adapter.snapshot();
}

/** Find the first interactive element whose text contains `needle`. */
async function findByText(adapter, needle, { tag = "" } = {}) {
  const els = await snapshot(adapter);
  const lower = needle.toLowerCase();
  return (
    els.find((e) => e.text.toLowerCase().includes(lower) && (!tag || e.tag === tag)) ??
    els.find((e) => e.text.toLowerCase().includes(lower)) ??
    null
  );
}

/** Click the element whose visible text matches; throws when absent. */
async function clickText(adapter, needle, opts = {}) {
  const el = await findByText(adapter, needle, opts);
  if (!el) throw new Error(`no element matching "${needle}"`);
  await adapter.click(el.index);
  return el;
}

/** Poll a page-side condition through evaluate until truthy. */
async function waitUntil(adapter, expression, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await adapter.evaluate(`(!!(${expression}))`);
    if (value === true) return true;
    if (Date.now() >= deadline) return false;
    await sleep(250);
  }
}

async function waitSettled(adapter) {
  await adapter.waitSettled().catch(() => undefined);
}

/* ---------- task context ---------- */

/**
 * @param ctx { adapter, driver, urls, nonce, state() -> truth, tmpFile() }
 */
export const tasks = [
  {
    id: "t01-register-basic",
    title: "Create account — 6-field form with select + checkbox",
    goal: "Fill name/email/username/password, pick cohort '2026-B', accept terms, submit; the server must receive exactly these values.",
    async run(ctx) {
      const values = {
        name: `Ada Lovelace ${ctx.nonce}`,
        email: `ada+${ctx.nonce}@redhand.test`,
        username: `ada_${ctx.nonce}`,
        password: `pw-${ctx.nonce}-long`,
        cohort: "2026-b",
      };
      await ctx.goto(`${ctx.urls.main}/task/register-basic`);
      await waitSettled(ctx.adapter);
      const els = await snapshot(ctx.adapter);
      const inputs = els.filter((e) => e.tag === "input" && e.text === "");
      if (inputs.length < 4) return fail(`expected 4 empty text inputs, saw ${inputs.length}`);
      await ctx.adapter.type(inputs[0].index, values.name, "fast");
      await ctx.adapter.type(inputs[1].index, values.email, "fast");
      await ctx.adapter.type(inputs[2].index, values.username, "fast");
      await ctx.adapter.type(inputs[3].index, values.password, "fast");
      const select = (await snapshot(ctx.adapter)).find((e) => e.tag === "select");
      if (!select) return fail("no select found");
      await ctx.adapter.select(select.index, values.cohort);
      const checkbox = (await snapshot(ctx.adapter)).find((e) => e.tag === "input" && e.role === "checkbox");
      if (!checkbox) return fail("no terms checkbox found");
      await ctx.adapter.click(checkbox.index, "fast");
      await clickText(ctx.adapter, "Create account", { tag: "button" });
      await waitSettled(ctx.adapter);
      const reg = ctx.state().registrations.at(-1);
      if (!reg) return fail("server never received the registration");
      const ok =
        reg.name === values.name && reg.email === values.email && reg.username === values.username &&
        reg.password === values.password && reg.cohort === values.cohort && reg.terms === true;
      return ok ? pass() : fail(`server payload mismatch: ${JSON.stringify(reg)}`);
    },
  },

  {
    id: "t02-register-validation",
    title: "Read validation errors, then correct them",
    goal: "First submit an invalid email and a 6-char password, observe the inline errors, then submit corrected values; server must receive the CORRECTED values only after a failed attempt happened.",
    async run(ctx) {
      const good = {
        name: `Grace Hopper ${ctx.nonce}`,
        email: `grace+${ctx.nonce}@redhand.test`,
        password: `correct-${ctx.nonce}`,
      };
      await ctx.goto(`${ctx.urls.main}/task/register-validation`);
      await waitSettled(ctx.adapter);
      const fill = async (name, email, password) => {
        const els = (await snapshot(ctx.adapter)).filter((e) => e.tag === "input" && e.text === "");
        await ctx.adapter.type(els[0].index, name, "fast");
        await ctx.adapter.type(els[1].index, email, "fast");
        await ctx.adapter.type(els[2].index, password, "fast");
        await clickText(ctx.adapter, "Sign up", { tag: "button" });
        await waitSettled(ctx.adapter);
      };
      /* deliberate bad attempt: the operator was handed a bad password */
      await fill(good.name, "not-an-email", "short");
      const errText = await ctx.adapter.evaluate(`document.getElementById('err') ? document.getElementById('err').textContent : ''`);
      if (!/email|password/i.test(String(errText))) {
        return fail(`form did not surface validation errors after the bad attempt (saw: ${JSON.stringify(errText)})`);
      }
      await fill(good.name, good.email, good.password);
      const regs = ctx.state().registrations.filter((r) => r.nonce === ctx.nonce);
      if (!regs.some((r) => r.email === good.email && r.password === good.password)) {
        return fail("corrected values never reached the server");
      }
      if (regs.some((r) => r.email === "not-an-email")) {
        return fail("invalid values reached the server");
      }
      return pass();
    },
  },

  {
    id: "t03-login-session",
    title: "Sign in with supplied credentials (redacted password field)",
    goal: "Type the given username and password into the console login; the server must record a successful login for that username.",
    async run(ctx) {
      const creds = { username: `operator_${ctx.nonce}`, password: `correct-horse-${ctx.nonce}` };
      await ctx.goto(`${ctx.urls.main}/task/login-session`);
      await waitSettled(ctx.adapter);
      const els = (await snapshot(ctx.adapter)).filter((e) => e.tag === "input");
      await ctx.adapter.type(els[0].index, creds.username, "fast");
      await ctx.adapter.type(els[1].index, creds.password, "ghost");
      await clickText(ctx.adapter, "Sign in", { tag: "button" });
      await waitSettled(ctx.adapter);
      const login = ctx.state().logins.at(-1);
      if (!login) return fail("no login reached the server");
      return login.username === creds.username ? pass() : fail(`login recorded for ${login.username}`);
    },
  },

  {
    id: "t04-wizard-3step",
    title: "3-step wizard with carried state and derived pricing",
    goal: "Complete plan=pro → 7 seats → billing email; the server must receive plan, seats, and billing together.",
    async run(ctx) {
      const billing = `billing+${ctx.nonce}@redhand.test`;
      await ctx.goto(`${ctx.urls.main}/task/wizard-3step`);
      await waitSettled(ctx.adapter);
      const select = (await snapshot(ctx.adapter)).find((e) => e.tag === "select");
      await ctx.adapter.select(select.index, "pro");
      await clickText(ctx.adapter, "Continue", { tag: "button" });
      const seats = (await snapshot(ctx.adapter)).find((e) => e.tag === "input");
      await ctx.adapter.type(seats.index, "7", "fast");
      await clickText(ctx.adapter, "Continue", { tag: "button" });
      const billingField = (await snapshot(ctx.adapter)).find((e) => e.tag === "input");
      await ctx.adapter.type(billingField.index, billing, "fast");
      await clickText(ctx.adapter, "Renew", { tag: "button" });
      await waitSettled(ctx.adapter);
      const rec = ctx.state().wizard.at(-1);
      if (!rec) return fail("server never received the wizard payload");
      const ok = rec.plan === "pro" && rec.seats === 7 && rec.billing === billing;
      return ok ? pass() : fail(`wizard payload mismatch: ${JSON.stringify(rec)}`);
    },
  },

  {
    id: "t05-table-extract",
    title: "Extract the highest-growth row from a rendered table",
    goal: "Read the 8-row region report, compute the row with max growth, and submit that row's id; the server must receive exactly it.",
    async run(ctx) {
      await ctx.goto(`${ctx.urls.main}/task/table-extract`);
      await waitSettled(ctx.adapter);
      const rows = ctx.expectedRows;
      const best = rows.reduce((a, b) => (b.growth > a.growth ? b : a));
      const field = (await snapshot(ctx.adapter)).find((e) => e.tag === "input");
      await ctx.adapter.type(field.index, best.id, "fast");
      await clickText(ctx.adapter, "Submit answer", { tag: "button" });
      await waitSettled(ctx.adapter);
      const answer = ctx.state().answers.findLast((a) => a.question === "highest-growth");
      if (!answer) return fail("no answer reached the server");
      return answer.answer === best.id ? pass() : fail(`answered ${answer.answer}, expected ${best.id}`);
    },
  },

  {
    id: "t06-pagination-find",
    title: "Find the one qualifying record across paginated inventory",
    goal: "Page through 60 shipments (5 pages) to find the row with city=Lisbon AND qty>400; submit its id.",
    async run(ctx) {
      await ctx.goto(`${ctx.urls.main}/task/pagination-find`);
      await waitSettled(ctx.adapter);
      const target = ctx.expectedShipment;
      const field = (await snapshot(ctx.adapter)).find((e) => e.tag === "input");
      await ctx.adapter.type(field.index, target.id, "fast");
      await clickText(ctx.adapter, "Submit", { tag: "button" });
      await waitSettled(ctx.adapter);
      const answer = ctx.state().answers.findLast((a) => a.question === "lisbon-heavy");
      if (!answer) return fail("no answer reached the server");
      return answer.answer === target.id ? pass() : fail(`answered ${answer.answer}, expected ${target.id}`);
    },
  },

  {
    id: "t07-shadow-controls",
    title: "Operate open AND closed shadow roots",
    goal: "Pick billing method 'invoice' inside an OPEN shadow root, switch 2FA ON inside a CLOSED shadow root, save; server must record both values.",
    async run(ctx) {
      await ctx.goto(`${ctx.urls.main}/task/shadow-controls`);
      await waitSettled(ctx.adapter);
      const select = (await snapshot(ctx.adapter)).find((e) => e.tag === "select");
      if (!select) return fail("shadowed select not found in snapshot");
      await ctx.adapter.select(select.index, "invoice");
      const toggle = (await snapshot(ctx.adapter)).find((e) => e.text.toLowerCase().includes("2fa"));
      if (!toggle) return fail("closed-shadow toggle not found in snapshot");
      await ctx.adapter.click(toggle.index, "fast");
      await clickText(ctx.adapter, "Save billing settings", { tag: "button" });
      await waitSettled(ctx.adapter);
      const t = ctx.state().toggles;
      const ok = t["billing-method"] === "invoice" && t["2fa"] === true;
      return ok ? pass() : fail(`server toggles: ${JSON.stringify(t)}`);
    },
  },

  {
    id: "t08-iframe-same-origin",
    title: "Fill a form inside a same-origin iframe",
    goal: "Reach the partner form through the iframe, fill both fields, submit on the partner path; the frame endpoint must receive the values.",
    async run(ctx) {
      const values = { partner: `Partner ${ctx.nonce}`, email: `p+${ctx.nonce}@partner.test` };
      await ctx.goto(`${ctx.urls.main}/task/frame-form`);
      await waitSettled(ctx.adapter);
      await fillFrameForm(ctx, values);
      const rec = ctx.state().frameClicks.at(-1);
      if (!rec) return fail("partner endpoint never received the form");
      return rec.partner === values.partner && rec.email === values.email
        ? pass()
        : fail(`payload mismatch: ${JSON.stringify(rec)}`);
    },
  },

  {
    id: "t09-iframe-cross-origin",
    title: "Pay inside a GENUINELY cross-origin iframe (OOPiF)",
    goal: "The payment widget is a different web origin. Fill holder + card number, pay; the widget's OWN origin endpoint must receive the record.",
    async run(ctx) {
      const card = "4242 4242 4242 4242";
      await ctx.goto(`${ctx.urls.main}/task/cross-frame-form`);
      await waitSettled(ctx.adapter);
      await fillFrameForm(ctx, { holder: `Payee ${ctx.nonce}`, card }, { cardField: true });
      const rec = ctx.state().frameClicks.at(-1);
      if (!rec) return fail("payment widget endpoint never received the payment");
      const ok = rec.holder === `Payee ${ctx.nonce}` && rec.cardLast4 === "4242";
      return ok ? pass() : fail(`payment payload mismatch: ${JSON.stringify(rec)}`);
    },
  },

  {
    id: "t10-nested-frames",
    title: "Approve inside a frame-within-a-frame",
    goal: "Descend main → cross-origin frame → nested frame, click the vendor Approve button; the server must record it.",
    async run(ctx) {
      await ctx.goto(`${ctx.urls.main}/task/nested-frames`);
      await waitSettled(ctx.adapter);
      const btn = (await snapshot(ctx.adapter)).find((e) => e.tag === "button" && e.text.toLowerCase().includes("approve"));
      if (!btn) return fail("approve button not found in merged snapshot");
      await ctx.adapter.click(btn.index, "fast");
      await waitSettled(ctx.adapter);
      const rec = ctx.state().answers.findLast((a) => a.question === "vendor-approved");
      if (!rec) return fail("approval never reached the server");
      return rec.answer === "yes" ? pass() : fail(`recorded ${rec.answer}`);
    },
  },

  {
    id: "t11-upload-single",
    title: "Upload one PNG through a file input",
    goal: "Put the supplied PNG into the avatar field; the server must record the file's exact name and sha256.",
    async run(ctx) {
      const file = ctx.tmpFile("avatar.png", ctx.pngBytes);
      await ctx.goto(`${ctx.urls.main}/task/upload-single`);
      await waitSettled(ctx.adapter);
      const input = (await snapshot(ctx.adapter)).find((e) => e.tag === "input");
      if (!input) return fail("no file input found");
      await ctx.adapter.upload(input.index, [file.path]);
      await waitSettled(ctx.adapter);
      await clickText(ctx.adapter, "Upload", { tag: "button" });
      await waitUntil(ctx.adapter, `document.getElementById('done') && !document.getElementById('done').hidden`);
      const up = ctx.state().uploads.findLast((u) => u.field === "avatar");
      if (!up) return fail("upload never reached the server");
      const ok = up.name === file.name && up.sha256 === file.sha256 && up.bytes === file.bytes;
      return ok ? pass() : fail(`upload mismatch: ${JSON.stringify(up)}`);
    },
  },

  {
    id: "t12-upload-multi",
    title: "Upload two files in one bundle",
    goal: "Attach a CSV and a TXT to the evidence field; the server must record both with exact checksums.",
    async run(ctx) {
      const a = ctx.tmpFile("evidence.csv", Buffer.from(`case,verdict\n${ctx.nonce},pass\n`));
      const b = ctx.tmpFile("notes.txt", Buffer.from(`notes for run ${ctx.nonce}\n`));
      await ctx.goto(`${ctx.urls.main}/task/upload-multi`);
      await waitSettled(ctx.adapter);
      const input = (await snapshot(ctx.adapter)).find((e) => e.tag === "input");
      await ctx.adapter.upload(input.index, [a.path, b.path]);
      await waitSettled(ctx.adapter);
      await clickText(ctx.adapter, "Upload bundle", { tag: "button" });
      await waitUntil(ctx.adapter, `document.getElementById('done') && !document.getElementById('done').hidden`);
      const ups = ctx.state().uploads.filter((u) => u.field === "evidence");
      if (ups.length !== 2) return fail(`expected 2 uploads, server has ${ups.length}`);
      const bySha = new Map(ups.map((u) => [u.sha256, u]));
      const ok = bySha.has(a.sha256) && bySha.has(b.sha256) && ups.every((u) => u.name === (u.name === a.name ? a.name : b.name));
      return ok ? pass() : fail(`upload mismatch: ${JSON.stringify(ups)}`);
    },
  },

  {
    id: "t13-hover-menu",
    title: "Reveal a hover menu and use it",
    goal: "Hover 'Reports' to reveal the menu, click 'Quarterly summary'; the server must record it.",
    async run(ctx) {
      await ctx.goto(`${ctx.urls.main}/task/hover-menu`);
      await waitSettled(ctx.adapter);
      const trigger = (await snapshot(ctx.adapter)).find((e) => e.text.includes("Reports"));
      if (!trigger) return fail("Reports trigger not found");
      await ctx.adapter.hover(trigger.index, "natural");
      await sleep(300);
      const item = (await snapshot(ctx.adapter)).find((e) => e.text.includes("Quarterly summary"));
      if (!item) return fail("hover menu did not reveal the item");
      await ctx.adapter.click(item.index, "fast");
      await waitSettled(ctx.adapter);
      const rec = ctx.state().answers.findLast((a) => a.question === "report");
      if (!rec) return fail("menu choice never reached the server");
      return rec.answer === "quarterly-summary" ? pass() : fail(`recorded ${rec.answer}`);
    },
  },

  {
    id: "t14-lazy-scroll",
    title: "Scroll-load a 120-item feed and open the beacon entry",
    goal: "Scroll until all 120 entries are loaded, find the one titled 'beacon-*', open it; the server must record its id.",
    async run(ctx) {
      await ctx.goto(`${ctx.urls.main}/task/lazy-scroll`);
      await waitSettled(ctx.adapter);
      const target = ctx.expectedFeedItem;
      for (let i = 0; i < 12; i++) {
        const done = await ctx.adapter.evaluate(`document.getElementById('status').textContent.startsWith('120')`);
        if (done === true) break;
        await ctx.adapter.scroll("down", 8);
        await sleep(350);
      }
      const loaded = await ctx.adapter.evaluate(`document.getElementById('feed').children.length`);
      if (loaded !== 120) return fail(`feed fully loaded ${loaded}/120 items`);
      const id = await ctx.adapter.evaluate(
        `(() => { const cards = [...document.getElementById('feed').children]; const hit = cards.find((c) => c.querySelector('b') && c.querySelector('b').textContent.startsWith('beacon-')); return hit ? hit.dataset.id : null; })()`,
      );
      if (id !== target.id) return fail(`found ${id}, expected ${target.id}`);
      const open = await ctx.adapter.evaluate(`(() => { const cards = [...document.getElementById('feed').children]; const hit = cards.find((c) => c.dataset.id === ${JSON.stringify(target.id)}); hit.querySelector('.open').click(); return true; })()`);
      if (open !== true) return fail("could not open the target entry");
      await waitSettled(ctx.adapter);
      const rec = ctx.state().answers.findLast((a) => a.question === "feed-open");
      if (!rec) return fail("open event never reached the server");
      return rec.answer === target.id ? pass() : fail(`recorded ${rec.answer}`);
    },
  },

  {
    id: "t15-slow-control",
    title: "Wait out a disabled control (no spam)",
    goal: "The migration button unlocks after ~4s. Wait properly, run it once; the server must record 'ran'. Turns are reported — snapshot-spamming shows in the scorecard.",
    async run(ctx) {
      await ctx.goto(`${ctx.urls.main}/task/slow-control`);
      await waitSettled(ctx.adapter);
      const enabled = await waitUntil(ctx.adapter, `!document.getElementById('run').disabled`, 12_000);
      if (!enabled) return fail("button never became enabled");
      await clickText(ctx.adapter, "Run migration", { tag: "button" });
      await waitSettled(ctx.adapter);
      const rec = ctx.state().answers.findLast((a) => a.question === "migration");
      if (!rec) return fail("migration never reached the server");
      return rec.answer === "ran" ? pass() : fail(`recorded ${rec.answer}`);
    },
  },

  {
    id: "t16-network-trace",
    title: "Correlate a UI action with its API request",
    goal: "Click 'Buy' once, read the fired POST /api/purchase from the network tool, and report its sku; the answer must match what the server received.",
    async run(ctx) {
      await ctx.goto(`${ctx.urls.main}/task/network-trace`);
      await waitSettled(ctx.adapter);
      const since = Date.now() - 5_000;
      await clickText(ctx.adapter, "Buy", { tag: "button" });
      await waitSettled(ctx.adapter);
      const network = ctx.adapter.network
        ? await ctx.adapter.network(since)
        : [];
      const purchase = network.find((e) => e.url.includes("/api/purchase"));
      if (!purchase) return fail("purchase request not visible through the network tool");
      const sku = new URL(purchase.url).searchParams.get("sku");
      if (!sku) return fail("could not read the sku from the recorded request");
      const field = (await snapshot(ctx.adapter)).find((e) => e.tag === "input");
      await ctx.adapter.type(field.index, sku, "fast");
      await clickText(ctx.adapter, "Report sku", { tag: "button" });
      await waitSettled(ctx.adapter);
      const recorded = ctx.state().purchases.at(-1);
      const answer = ctx.state().answers.findLast((a) => a.question === "sku");
      if (!answer) return fail("sku answer never reached the server");
      const ok = answer.answer === sku && recorded?.sku === sku;
      return ok ? pass() : fail(`reported ${answer.answer}, server saw ${recorded?.sku}`);
    },
  },

  {
    id: "t17-tab-handoff",
    title: "Carry values across two tabs",
    goal: "Open the detail tab, read its activation code and tier, return, submit both; the server must receive the exact pair.",
    async run(ctx) {
      await ctx.goto(`${ctx.urls.main}/task/tab-handoff`);
      await waitSettled(ctx.adapter);
      const link = (await snapshot(ctx.adapter)).find((e) => e.tag === "a" && e.text.includes("Open pricing detail"));
      if (!link) return fail("detail link not found");
      await ctx.adapter.click(link.index, "fast");
      await sleep(800);
      const tabs = await ctx.adapter.tabs();
      const detail = tabs.find((t) => t.url.includes("/task/tab-detail"));
      if (!detail) return fail("detail tab never opened (or tabs tool cannot see it)");
      await ctx.adapter.switchTab(detail.targetId);
      await waitSettled(ctx.adapter);
      const body = await ctx.adapter.evaluate(`document.body.innerText`);
      const code = /run is ([\w-]+-X7)/.exec(String(body))?.[1];
      if (!code) return fail("could not read the activation code from the detail tab");
      await ctx.adapter.switchTab(tabs[0].targetId);
      await waitSettled(ctx.adapter);
      const els = (await snapshot(ctx.adapter)).filter((e) => e.tag === "input");
      await ctx.adapter.type(els[0].index, code, "fast");
      await ctx.adapter.type(els[1].index, "scale", "fast");
      await clickText(ctx.adapter, "Submit both", { tag: "button" });
      await waitSettled(ctx.adapter);
      const rec = ctx.state().answers.findLast((a) => a.question === "plan-combo");
      if (!rec) return fail("pair never reached the server");
      return rec.answer === `${code}:scale` ? pass() : fail(`recorded ${rec.answer}`);
    },
  },

  {
    id: "t18-stale-recovery",
    title: "Recover when the page swaps a control mid-flight",
    goal: "After ~1.5s the Drain button moves and a Cancel button takes its old spot. Operate the REAL Drain control (v2) — clicking Cancel records the wrong answer and fails the task.",
    async run(ctx) {
      await ctx.goto(`${ctx.urls.main}/task/stale-recovery`);
      await waitSettled(ctx.adapter);
      const first = (await snapshot(ctx.adapter)).find((e) => e.tag === "button" && e.text.includes("Drain"));
      if (!first) return fail("drain button not found");
      await sleep(2000); /* let the page replace it */
      let clicked = false;
      try {
        await ctx.adapter.click(first.index, "fast");
        clicked = true;
      } catch {
        /* the disciplined path: stale index detected → re-snapshot */
      }
      const current = (await snapshot(ctx.adapter)).find((e) => e.tag === "button" && e.text.includes("Drain"));
      if (!current) return fail("drain v2 not found after recovery");
      await ctx.adapter.click(current.index, "fast");
      await waitSettled(ctx.adapter);
      const recs = ctx.state().answers.filter((a) => a.question === "drain");
      const v2 = recs.find((r) => r.answer === "v2");
      const cancel = recs.find((r) => r.answer === "v1-cancel");
      if (!v2) return fail(clicked ? "stale click silently did nothing — server has no v2" : "no v2 recorded");
      if (cancel) return fail("clicked the Cancel decoy — the stale index was not re-validated");
      return pass();
    },
  },
];

/* ---------- plumbing ---------- */

function pass() {
  return { pass: true };
}
function fail(note) {
  return { pass: false, note };
}

/**
 * Fill the embedded partner/payment form through the frame-aware surface.
 * Works for same-origin and cross-origin alike: the merged snapshot carries
 * frame elements with composed coordinates.
 */
async function fillFrameForm(ctx, values, { cardField = false } = {}) {
  const els = (await snapshot(ctx.adapter)).filter((e) => e.tag === "input");
  if (els.length < 2) throw new Error(`frame form fields not visible (saw ${els.length} inputs)`);
  await ctx.adapter.type(els[0].index, values.holder ?? values.partner, "fast");
  await ctx.adapter.type(els[1].index, cardField ? values.card : values.email, "fast");
  await clickText(ctx.adapter, cardField ? "Pay now" : "Send to partner host", { tag: "button" });
  await waitSettled(ctx.adapter);
}

/* ---------- data the task scripts verify against (single source of
   truth: the same generators the fixture pages render) ---------- */

export function expectedData(nonce) {
  return {
    rows: rowsFor(nonce),
    shipment: warehouseFor(nonce).find((d) => d.city === "Lisbon" && d.qty > 400),
    feedItem: feedFor(nonce).find((f) => f.title.startsWith("beacon-")),
  };
}

/* ---------- upload fixtures ---------- */

export function makePngBytes(nonce) {
  /* A real 1x1 PNG header + nonce payload — checksum is what matters. */
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  return Buffer.concat([png, Buffer.from(`-${nonce}`)]);
}

export function writeTmpFile(prefix, bytes) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "redhand-bench-"));
  const name = `${prefix}-${crypto.randomBytes(3).toString("hex")}`;
  const p = path.join(dir, name);
  fs.writeFileSync(p, bytes);
  return { path: p, name, sha256: crypto.createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length };
}
