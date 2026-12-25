import { z } from "zod";

/**
 * Zod schemas for every external boundary of the core package:
 * the CDP HTTP discovery endpoints and the shape of element snapshots
 * produced by the in-page executor.
 */

/** GET /json/version — browser-level discovery payload. */
export const browserVersionSchema = z
  .object({
    webSocketDebuggerUrl: z.string().min(1),
    Browser: z.string().optional(),
    "Protocol-Version": z.string().optional(),
    "User-Agent": z.string().optional(),
  })
  .passthrough();

export type BrowserVersion = z.infer<typeof browserVersionSchema>;

/** Single entry from GET /json/list (page/iframe/service-worker targets). */
export const targetInfoSchema = z.object({
  targetId: z.string().min(1),
  type: z.string().max(32),
  title: z.string().transform((s) => s.slice(0, 200)).optional(),
  url: z.string().transform((s) => s.slice(0, 500)).optional(),
  attached: z.boolean().optional(),
  /** True when the browser reports this page as the user's focused tab
   *  (bridge tabs only — the CDP /json/list has no focus signal). */
  active: z.boolean().optional(),
});

export type TargetInfo = z.infer<typeof targetInfoSchema>;

/** GET /json/list — full target list. */
export const targetListSchema = z.array(targetInfoSchema);

/** Result of Target.attachToTarget with flatten:true. */
export const attachResultSchema = z.object({ sessionId: z.string().min(1) });

/** Rectangle in page viewport coordinates (CSS pixels). */
export const rectSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});

export type Rect = z.infer<typeof rectSchema>;

/** One interactive element as reported by the in-page executor snapshot. */
export const elementSchema = z.object({
  index: z.number().int().min(1),
  tag: z.string().min(1).max(32),
  role: z.string().max(64).optional(),
  text: z.string().max(200).optional(),
  ariaLabel: z.string().max(200).optional(),
  placeholder: z.string().max(200).optional(),
  href: z.string().max(500).optional(),
  disabled: z.boolean().optional(),
  inShadow: z.boolean().optional(),
  inFrame: z.boolean().optional(),
  rect: rectSchema,
});

export type RedhandElement = z.infer<typeof elementSchema>;

export const snapshotSchema = z.array(elementSchema).max(1500);

export type Snapshot = z.infer<typeof snapshotSchema>;

/** Piercing counters from one snapshot walk (shadow roots + same-origin iframes). */
export const piercingReportSchema = z.object({
  shadowRoots: z.number().int().min(0),
  closedShadowRoots: z.number().int().min(0),
  sameOriginFrames: z.number().int().min(0),
  crossOriginFramesSkipped: z.number().int().min(0),
  /** OOPIF frames pierced through separate CDP sessions (driver-side count). */
  crossOriginFramesPierced: z.number().int().min(0).optional(),
  /** Same-site cross-origin frames pierced in-process via isolated worlds
   *  (driver-side count; no separate CDP target exists for them). */
  inProcessCrossOriginFrames: z.number().int().min(0).optional(),
});

export type PiercingReport = z.infer<typeof piercingReportSchema>;

/** Executor snapshot() envelope: elements, the piercing report, and the
 *  executor's own integrity flag (no extra round trip to check tampering). */
export const snapshotEnvelopeSchema = z.object({
  elements: snapshotSchema,
  piercing: piercingReportSchema,
  tampered: z.boolean(),
});

export type SnapshotEnvelope = z.infer<typeof snapshotEnvelopeSchema>;

/** One per-field result of executor findFields (browser_fill matching). */
export const findFieldMatchSchema = z.object({
  request: z.number().int().min(0),
  ok: z.boolean(),
  index: z.number().int().min(1).optional(),
  matchedBy: z.string().max(64).optional(),
  tag: z.string().max(32).optional(),
  fieldType: z.string().max(32).optional(),
  checked: z.boolean().optional(),
  error: z.string().max(300).optional(),
});

export type FieldMatch = z.infer<typeof findFieldMatchSchema>;

export const findFieldsResultSchema = z.object({
  matches: z.array(findFieldMatchSchema).max(200),
});

export type FindFieldsResult = z.infer<typeof findFieldsResultSchema>;

/** Executor extract() result: tables as header-keyed rows, cards as field maps. */
export const extractResultSchema = z.object({
  selector: z.string().max(500),
  matched: z.number().int().min(0),
  truncated: z.boolean(),
  tables: z
    .array(
      z.object({
        headers: z.array(z.string().max(200)).optional(),
        rows: z
          .array(
            z.union([
              z.array(z.string().max(200)),
              z.record(z.string().max(80), z.string().max(200)),
            ]),
          )
          .max(500),
      }),
    )
    .max(50),
  records: z.array(z.record(z.string().max(80), z.string().max(200))).max(1000),
});

export type ExtractResult = z.infer<typeof extractResultSchema>;

/** Executor checkAwait() result: per-condition state at poll time. */
export const checkAwaitResultSchema = z.object({
  url: z.string().max(2000),
  textPresent: z.boolean().optional(),
  textGone: z.boolean().optional(),
  selectorCount: z.number().int().min(0).optional(),
  selectorError: z.string().max(300).optional(),
});

export type CheckAwaitResult = z.infer<typeof checkAwaitResultSchema>;

/** Executor domClick() result — the occluded-tab fallback path. */
export const domClickResultSchema = z.object({
  ok: z.boolean(),
  defaultPrevented: z.boolean().optional(),
  error: z.string().max(300).optional(),
});

export type DomClickResult = z.infer<typeof domClickResultSchema>;

/** Executor markUpload() result — flags an indexed file input for CDP upload. */
export const markUploadResultSchema = z.object({
  ok: z.boolean(),
  isFile: z.boolean().optional(),
  error: z.string().max(300).optional(),
});

export type MarkUploadResult = z.infer<typeof markUploadResultSchema>;

/** Executor fireChange() result — post-upload input/change dispatch. */
export const changeResultSchema = z.object({ ok: z.boolean() });

export type ChangeResult = z.infer<typeof changeResultSchema>;

/** One fuzzy resolve candidate (browser_act target matching). */
export const resolveMatchSchema = z.object({
  index: z.number().int().min(1),
  tag: z.string().max(32),
  text: z.string().max(80).optional(),
  ariaLabel: z.string().max(80).optional(),
  score: z.number().int().min(1).max(100),
});

export type ResolveMatch = z.infer<typeof resolveMatchSchema>;

/** Executor resolveElement() result. */
export const resolveResultSchema = z.object({
  matches: z.array(resolveMatchSchema).max(8),
});

export type ResolveResult = z.infer<typeof resolveResultSchema>;

/** Executor highlight() result. */
export const highlightResultSchema = z.object({
  done: z.boolean(),
  rect: rectSchema.optional(),
});

export type HighlightResult = z.infer<typeof highlightResultSchema>;

/** Result envelope of Runtime.evaluate with returnByValue:true. */
export const evaluateResultSchema = z.object({
  result: z.object({
    type: z.string().optional(),
    value: z.unknown().optional(),
    description: z.string().optional(),
  }),
  exceptionDetails: z
    .object({
      text: z.string(),
      exception: z.object({ description: z.string().optional() }).optional(),
    })
    .optional(),
});

export type EvaluateResult = z.infer<typeof evaluateResultSchema>;
