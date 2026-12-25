import { z } from "zod";
import type { CdpClient } from "./cdp-client.js";
import { RedhandError } from "./errors.js";
import {
  rectSchema,
  snapshotEnvelopeSchema,
  findFieldsResultSchema,
  extractResultSchema,
  checkAwaitResultSchema,
  domClickResultSchema,
  highlightResultSchema,
  markUploadResultSchema,
  changeResultSchema,
  resolveResultSchema,
  type EvaluateResult,
  type RedhandElement,
  type Rect,
  type SnapshotEnvelope,
  type FindFieldsResult,
  type ExtractResult,
  type CheckAwaitResult,
  type DomClickResult,
  type HighlightResult,
  type MarkUploadResult,
  type ChangeResult,
  type ResolveResult,
} from "./schema.js";
import { EXECUTOR_SOURCE, EXECUTOR_VERSION } from "@redhand/executor";

/**
 * Element index layer: installs the in-page executor into a target session,
 * collects indexed interactive-element snapshots, and computes snapshot diffs.
 * All page-side work happens inside the executor; this module is orchestration
 * + zod boundaries only.
 */

const liveRectSchema = z.object({ rect: rectSchema.nullable() });
const boolResultSchema = z.object({ ok: z.boolean() });

/** Install the executor into the current document of a session. */
export async function installExecutor(cdp: CdpClient, sessionId: string): Promise<void> {
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: EXECUTOR_SOURCE }, { sessionId });
  await cdp.send("Runtime.evaluate", { expression: EXECUTOR_SOURCE, returnByValue: true }, { sessionId });
}

/** Install the executor into an ISOLATED WORLD of a session's document —
 *  the in-process cross-origin frame path (same session, separate context). */
export async function installExecutorInContext(cdp: CdpClient, sessionId: string, contextId: number): Promise<void> {
  await cdp.send(
    "Runtime.evaluate",
    { expression: EXECUTOR_SOURCE, returnByValue: true, contextId },
    { sessionId },
  );
}

function unwrapEvaluate(raw: EvaluateResult, what: string): unknown {
  if (raw.exceptionDetails) {
    const desc = raw.exceptionDetails.exception?.description ?? raw.exceptionDetails.text;
    throw new RedhandError("PROTOCOL_ERROR", `Executor failed during ${what}: ${desc}`, raw.exceptionDetails);
  }
  return raw.result.value;
}

/**
 * Collect an indexed snapshot of interactive elements in the attached tab.
 * The executor performs discovery (piercing shadow roots and same-origin
 * iframes), overlap pruning and viewport filtering; results are zod-validated
 * here before reaching callers.
 */
export async function snapshot(cdp: CdpClient, sessionId: string, contextId?: number): Promise<SnapshotEnvelope> {
  const raw = await cdp.evaluate(sessionId, "window.__redhand.snapshot()", false, contextId);
  const value = unwrapEvaluate(raw, "snapshot");
  const parsed = snapshotEnvelopeSchema.safeParse(value);
  if (!parsed.success) {
    throw new RedhandError("VALIDATION", "Executor snapshot failed validation", parsed.error.issues);
  }
  return parsed.data;
}

/** Recompute the live rect of an indexed element (element may be null). */
export async function liveRect(cdp: CdpClient, sessionId: string, index: number, contextId?: number): Promise<Rect | null> {
  const raw = await cdp.evaluate(sessionId, `window.__redhand.liveRect(${index})`, false, contextId);
  const parsed = liveRectSchema.safeParse(unwrapEvaluate(raw, "liveRect"));
  if (!parsed.success) {
    throw new RedhandError("VALIDATION", "Executor liveRect failed validation", parsed.error.issues);
  }
  return parsed.data.rect;
}

/** Focus an indexed element; returns whether it actually took focus. */
export async function focusElement(cdp: CdpClient, sessionId: string, index: number, contextId?: number): Promise<boolean> {
  const raw = await cdp.evaluate(sessionId, `window.__redhand.focus(${index})`, false, contextId);
  const parsed = boolResultSchema.safeParse(unwrapEvaluate(raw, "focus"));
  if (!parsed.success) {
    throw new RedhandError("VALIDATION", "Executor focus failed validation", parsed.error.issues);
  }
  return parsed.data.ok;
}

/** Scroll an indexed element into the center of the viewport. */
export async function scrollIntoView(cdp: CdpClient, sessionId: string, index: number, contextId?: number): Promise<void> {
  const raw = await cdp.evaluate(sessionId, `window.__redhand.scrollIntoView(${index})`, false, contextId);
  z.object({ done: z.boolean() }).parse(unwrapEvaluate(raw, "scrollIntoView"));
}

/** Select an option on an indexed <select> and fire a bubbling change event. */
export async function selectOption(cdp: CdpClient, sessionId: string, index: number, value: string): Promise<boolean> {
  const expression = `window.__redhand.selectOption(${index}, ${JSON.stringify(value)})`;
  const raw = await cdp.evaluate(sessionId, expression);
  const parsed = boolResultSchema.safeParse(unwrapEvaluate(raw, "selectOption"));
  if (!parsed.success) {
    throw new RedhandError("VALIDATION", "Executor selectOption failed validation", parsed.error.issues);
  }
  return parsed.data.ok;
}

/** Match form fields for browser_fill (label/aria/name/id/placeholder/index). */
export async function findFields(cdp: CdpClient, sessionId: string, requests: Array<{ index?: number; field?: string; value: string }>): Promise<FindFieldsResult> {
  const expression = `window.__redhand.findFields(${JSON.stringify(requests)})`;
  const raw = await cdp.evaluate(sessionId, expression);
  const parsed = findFieldsResultSchema.safeParse(unwrapEvaluate(raw, "findFields"));
  if (!parsed.success) {
    throw new RedhandError("VALIDATION", "Executor findFields failed validation", parsed.error.issues);
  }
  return parsed.data;
}

/** Structured extraction (tables → header-keyed rows, cards → field maps). */
export async function extract(cdp: CdpClient, sessionId: string, spec: { selector?: string; anchorIndex?: number; limit?: number }): Promise<ExtractResult> {
  const expression = `window.__redhand.extract(${JSON.stringify(spec)})`;
  const raw = await cdp.evaluate(sessionId, expression);
  const value = unwrapEvaluate(raw, "extract") as ExtractResult | { error: string };
  if (value && typeof value === "object" && "error" in value && typeof value.error === "string") {
    throw new RedhandError("VALIDATION", value.error, { spec });
  }
  const parsed = extractResultSchema.safeParse(value);
  if (!parsed.success) {
    throw new RedhandError("VALIDATION", "Executor extract failed validation", parsed.error.issues);
  }
  return parsed.data;
}

/** Evaluate await-conditions (text present/gone, selector count) page-side. */
export async function checkAwait(cdp: CdpClient, sessionId: string, spec: { text?: string; gone?: string; selector?: string }): Promise<CheckAwaitResult> {
  const expression = `window.__redhand.checkAwait(${JSON.stringify(spec)})`;
  const raw = await cdp.evaluate(sessionId, expression);
  const parsed = checkAwaitResultSchema.safeParse(unwrapEvaluate(raw, "checkAwait"));
  if (!parsed.success) {
    throw new RedhandError("VALIDATION", "Executor checkAwait failed validation", parsed.error.issues);
  }
  return parsed.data;
}

/** DOM-level click fallback for occluded/background tabs (isTrusted=false). */
export async function domClick(cdp: CdpClient, sessionId: string, index: number, contextId?: number): Promise<DomClickResult> {
  const raw = await cdp.evaluate(sessionId, `window.__redhand.domClick(${index})`, false, contextId);
  const parsed = domClickResultSchema.safeParse(unwrapEvaluate(raw, "domClick"));
  if (!parsed.success) {
    throw new RedhandError("VALIDATION", "Executor domClick failed validation", parsed.error.issues);
  }
  return parsed.data;
}

/** Draw a temporary highlight outline around an indexed element. */
export async function highlight(cdp: CdpClient, sessionId: string, index: number): Promise<HighlightResult> {
  const raw = await cdp.evaluate(sessionId, `window.__redhand.highlight(${index})`);
  const parsed = highlightResultSchema.safeParse(unwrapEvaluate(raw, "highlight"));
  if (!parsed.success) {
    throw new RedhandError("VALIDATION", "Executor highlight failed validation", parsed.error.issues);
  }
  return parsed.data;
}

/** Flag an indexed element as the upload target (must be a file input). */
export async function markUploadTarget(cdp: CdpClient, sessionId: string, index: number): Promise<MarkUploadResult> {
  const raw = await cdp.evaluate(sessionId, `window.__redhand.markUpload(${index})`);
  const parsed = markUploadResultSchema.safeParse(unwrapEvaluate(raw, "markUpload"));
  if (!parsed.success) {
    throw new RedhandError("VALIDATION", "Executor markUpload failed validation", parsed.error.issues);
  }
  return parsed.data;
}

/** Fire input+change on an indexed element after a CDP file assignment. */
export async function dispatchChange(cdp: CdpClient, sessionId: string, index: number): Promise<ChangeResult> {
  const raw = await cdp.evaluate(sessionId, `window.__redhand.fireChange(${index})`);
  const parsed = changeResultSchema.safeParse(unwrapEvaluate(raw, "fireChange"));
  if (!parsed.success) {
    throw new RedhandError("VALIDATION", "Executor fireChange failed validation", parsed.error.issues);
  }
  return parsed.data;
}

/** Fuzzy-match a text query against the currently indexed elements. */
export async function resolveElements(cdp: CdpClient, sessionId: string, text: string): Promise<ResolveResult> {
  const raw = await cdp.evaluate(sessionId, `window.__redhand.resolveElement(${JSON.stringify({ text })})`);
  const parsed = resolveResultSchema.safeParse(unwrapEvaluate(raw, "resolveElement"));
  if (!parsed.success) {
    throw new RedhandError("VALIDATION", "Executor resolveElement failed validation", parsed.error.issues);
  }
  return parsed.data;
}

/** Remove the highlight outline. */
export async function unhighlight(cdp: CdpClient, sessionId: string): Promise<void> {
  await cdp.evaluate(sessionId, "window.__redhand.unhighlight()");
}

export interface SnapshotDiff {
  added: RedhandElement[];
  removed: RedhandElement[];
  changed: Array<{ index: number; field: string; before: unknown; after: unknown }>;
}

/**
 * Diff two snapshots by element index. Elements are matched on their index;
 * fields compared: tag, text, ariaLabel, placeholder, href, rect.
 */
export function diffSnapshots(before: RedhandElement[], after: RedhandElement[]): SnapshotDiff {
  const beforeByIndex = new Map(before.map((el) => [el.index, el]));
  const afterByIndex = new Map(after.map((el) => [el.index, el]));
  const added: RedhandElement[] = [];
  const removed: RedhandElement[] = [];
  const changed: SnapshotDiff["changed"] = [];
  const comparableFields = ["tag", "text", "ariaLabel", "placeholder", "href"] as const;

  for (const el of after) {
    const old = beforeByIndex.get(el.index);
    if (!old) {
      added.push(el);
      continue;
    }
    for (const field of comparableFields) {
      if ((old[field] ?? undefined) !== (el[field] ?? undefined)) {
        changed.push({ index: el.index, field, before: old[field], after: el[field] });
      }
    }
    const rectDiff = !rectEquals(old.rect, el.rect);
    if (rectDiff) {
      changed.push({ index: el.index, field: "rect", before: old.rect, after: el.rect });
    }
  }
  for (const el of before) {
    if (!afterByIndex.has(el.index)) {
      removed.push(el);
    }
  }
  return { added, removed, changed };
}

function rectEquals(a: Rect, b: Rect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/** Human-readable snapshot rendering for LLM prompts (one line per element). */
export function renderSnapshot(elements: RedhandElement[]): string {
  const lines = elements.map((el) => {
    const rectPart = `rect=(${Math.round(el.rect.x)},${Math.round(el.rect.y)},${Math.round(el.rect.width)},${Math.round(el.rect.height)})`;
    const rolePart = el.role ? ` [role=${el.role}]` : "";
    const textPart = el.text ? ` "${el.text}"` : el.ariaLabel ? ` "${el.ariaLabel}"` : el.placeholder ? ` (placeholder: ${el.placeholder})` : "";
    const disabledPart = el.disabled === true ? " [disabled]" : "";
    const containerPart = el.inShadow && el.inFrame ? " (shadow+frame)" : el.inShadow ? " (shadow)" : el.inFrame ? " (frame)" : "";
    return `${el.index} <${el.tag}${rolePart}>${textPart} ${rectPart}${disabledPart}${containerPart}`;
  });
  return lines.join("\n");
}

/** Piercing footer rendered under snapshots — what was pierced, what was not. */
export function renderPiercing(report: SnapshotEnvelope["piercing"]): string {
  const parts: string[] = [];
  if (report.shadowRoots > 0) {
    parts.push(`${report.shadowRoots} shadow root(s) pierced (${report.closedShadowRoots} closed)`);
  }
  if (report.sameOriginFrames > 0) {
    parts.push(`${report.sameOriginFrames} same-origin iframe(s) descended`);
  }
  if (report.crossOriginFramesPierced !== undefined && report.crossOriginFramesPierced > 0) {
    parts.push(`${report.crossOriginFramesPierced} cross-origin iframe(s) pierced (OOPiF sessions)`);
  }
  if (report.crossOriginFramesSkipped > 0) {
    parts.push(
      report.crossOriginFramesPierced !== undefined && report.crossOriginFramesPierced > 0
        ? `${report.crossOriginFramesSkipped} cross-origin iframe(s) still out of reach`
        : `${report.crossOriginFramesSkipped} cross-origin iframe(s) skipped (not same-origin — content inaccessible by design)`,
    );
  }
  return parts.length > 0 ? parts.join(" · ") : "no shadow roots or iframes on page";
}

/** Current executor version marker (bumped together with the executor package). */
export const executorVersion = EXECUTOR_VERSION;
