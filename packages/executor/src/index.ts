/**
 * The in-page executor — the zero-dependency engine injected into every page.
 *
 * This file exports the executor as a single self-evaluating source string.
 * The source is dependency-free vanilla JavaScript (no backticks, no template
 * expressions, ES5-compatible) so it can be evaluated verbatim in any page
 * context via Runtime.evaluate or Page.addScriptToEvaluateOnNewDocument.
 */

export const EXECUTOR_VERSION = "4.3.1";

export const EXECUTOR_SOURCE = `
(function () {
  'use strict';

  var INDEX_ATTR = 'data-redhand-id';
  var COLLECT_CAP = 2000;
  var MAX_CANDIDATES = 1500;
  var OVERLAP_RATIO = 0.8;
  var IMG_MIN_SIZE = 28;
  var TEXT_LIMIT = 80;
  var registry = {};
  var offsets = {};
  var nextFreshIndex = 1;
  var tampered = false;

  var BLACKLIST = {
    SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, META: 1, LINK: 1, TITLE: 1,
    TEMPLATE: 1, SVG: 1, HEAD: 1, BASE: 1, BR: 1, HR: 1, IFRAME: 1
  };

  var CLICKABLE_TAGS = {
    A: 1, BUTTON: 1, INPUT: 1, SELECT: 1, TEXTAREA: 1, LABEL: 1, SUMMARY: 1
  };

  var CLICKABLE_ROLES = {
    button: 1, link: 1, checkbox: 1, radio: 1, menuitem: 1, menuitemcheckbox: 1,
    menuitemradio: 1, tab: 1, option: 1, switch: 1, textbox: 1, searchbox: 1,
    combobox: 1, slider: 1, treeitem: 1, listbox: 1, spinbutton: 1
  };

  /* Implicit ARIA roles (HTML-AAM): snapshot entries carry a role even when
     the page author wrote no explicit role attribute — an <input
     type="checkbox"> IS a checkbox to any a11y-aware consumer. Annotation
     only: discovery/filtering never consults this, so the indexed element
     set is unchanged. Explicit role attributes always win. */
  var IMPLICIT_TAG_ROLES = {
    BUTTON: 'button',
    SELECT: 'combobox',
    TEXTAREA: 'textbox',
    DATALIST: 'listbox',
    OPTION: 'option',
    PROGRESS: 'progressbar',
    DIALOG: 'dialog',
    H1: 'heading', H2: 'heading', H3: 'heading',
    H4: 'heading', H5: 'heading', H6: 'heading',
    MAIN: 'main', NAV: 'navigation', ASIDE: 'complementary',
    HEADER: 'banner', FOOTER: 'contentinfo'
  };
  var IMPLICIT_INPUT_ROLES = {
    checkbox: 'checkbox', radio: 'radio',
    button: 'button', submit: 'button', reset: 'button', image: 'button',
    range: 'slider', number: 'spinbutton', search: 'searchbox',
    email: 'textbox', tel: 'textbox', url: 'textbox', password: 'textbox',
    text: 'textbox', date: 'textbox', time: 'textbox',
    'datetime-local': 'textbox', month: 'textbox', week: 'textbox'
  };
  function implicitRole(el) {
    var tag = el.tagName;
    if (tag === 'INPUT') {
      var type = (el.getAttribute('type') || 'text').toLowerCase();
      return IMPLICIT_INPUT_ROLES[type] || null;
    }
    if (tag === 'A' && el.getAttribute('href') !== null) { return 'link'; }
    if (tag === 'SELECT' && (el.multiple || Number(el.getAttribute('size')) > 1)) { return 'listbox'; }
    var mapped = IMPLICIT_TAG_ROLES[tag];
    if (mapped) { return mapped; }
    if (el.isContentEditable) { return 'textbox'; }
    return null;
  }

  var BANNER_ID = 'redhand-overlay-banner';
  var CURSOR_ID = 'redhand-cursor-overlay';
  var CARD_ID = 'redhand-view-card';
  var TOAST_ID = 'redhand-tab-toast';

  function tabLabel() {
    var t = document.title || window.location.hostname || 'this tab';
    return t.length > 44 ? t.slice(0, 44) + '...' : t;
  }

  /* ---------- visibility layer (banner, cursor, card, toast) ---------- */

  var GLASS = 'background:rgba(11,14,20,.92);color:#E6E9EF;backdrop-filter:blur(10px);'
    + '-webkit-backdrop-filter:blur(10px);font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;'
    + 'pointer-events:none;';

  function ensureOverlay() {
    if (!document.body) { return; }
    if (!document.getElementById(BANNER_ID)) {
      var b = document.createElement('div');
      b.id = BANNER_ID;
      b.setAttribute('style', 'position:fixed;top:10px;left:50%;transform:translateX(-50%);'
        + 'z-index:2147483647;display:flex;align-items:center;gap:8px;padding:7px 14px 7px 11px;'
        + 'border-radius:4px;border:1px solid rgba(255,59,78,.45);border-left:3px solid #FF3B4E;'
        + 'box-shadow:0 4px 18px rgba(0,0,0,.5);opacity:.96;white-space:nowrap;max-width:62vw;'
        + 'overflow:hidden;transition:opacity .3s ease;' + GLASS + 'font-size:11.5px;');
      /* Built with DOM APIs only — innerHTML assignment throws on pages with a
         Trusted Types CSP (require-trusted-types-for), which made snapshots
         impossible there. textContent/appendChild never need TrustedHTML. */
      var pulse = document.createElement('span');
      pulse.className = 'rh-pulse';
      pulse.setAttribute('style', 'width:8px;height:8px;border-radius:50%;background:#FF3B4E;'
        + 'flex:0 0 auto;animation:rhPulse 1.6s ease-in-out infinite;');
      var label = document.createElement('span');
      label.className = 'rh-banner-text';
      b.appendChild(pulse);
      b.appendChild(label);
      document.body.appendChild(b);
      var style = document.createElement('style');
      style.textContent = '@keyframes rhPulse{0%,100%{opacity:1;transform:scale(1)}50%{opacity:.35;transform:scale(.7)}}';
      document.head.appendChild(style);
      setBannerDefault();
    }
    if (!document.getElementById(CURSOR_ID)) {
      var c = document.createElement('div');
      c.id = CURSOR_ID;
      c.setAttribute('style', 'position:fixed;left:0;top:0;z-index:2147483646;pointer-events:none;'
        + 'width:20px;height:20px;transform:translate(-100px,-100px);transition:transform 50ms linear;'
        + 'opacity:0;filter:drop-shadow(0 1px 4px rgba(255,59,78,.6))');
      c.appendChild(buildCursorSvg(20));
      document.body.appendChild(c);
    }
  }

  function setBannerDefault() {
    var b = document.getElementById(BANNER_ID);
    if (b) {
      b.querySelector('.rh-banner-text').textContent = 'redhand is operating: ' + tabLabel();
    }
  }

  function setBanner(text) {
    ensureOverlay();
    var b = document.getElementById(BANNER_ID);
    if (b) {
      b.querySelector('.rh-banner-text').textContent = text;
    }
  }

  /* Announce what the agent is doing ON THE OPERATED TAB.
     Self-gates: the card/banner variants only render when the user is
     actually looking at this tab (visibilityState === 'visible'). */
  function announce(kind) {
    if (document.visibilityState !== 'visible') {
      setBannerDefault();
      return;
    }
    ensureOverlay();
    if (kind === 'viewed') {
      var old = document.getElementById(CARD_ID);
      if (old && old.parentNode) { old.parentNode.removeChild(old); }
      var card = document.createElement('div');
      card.id = CARD_ID;
      card.setAttribute('style', 'position:fixed;top:52px;left:50%;transform:translateX(-50%);'
        + 'z-index:2147483647;display:flex;gap:10px;align-items:flex-start;padding:10px 14px 10px 12px;'
        + 'border-radius:4px;border:1px solid rgba(255,59,78,.45);border-left:3px solid #FF3B4E;'
        + 'box-shadow:0 8px 28px rgba(0,0,0,.55);opacity:0;transition:opacity .25s ease,transform .25s ease;'
        + 'transform:translateY(-6px);max-width:440px;' + GLASS + 'font-size:11.5px;');
      var iconWrap = document.createElement('div');
      iconWrap.setAttribute('style', 'flex:0 0 auto');
      iconWrap.appendChild(buildCursorSvg(18));
      var body = document.createElement('div');
      var head = document.createElement('div');
      head.setAttribute('style', 'font-weight:700;color:#FF3B4E;margin-bottom:3px');
      head.textContent = 'agent viewed this page';
      var who = document.createElement('div');
      who.setAttribute('style', 'color:#E6E9EF');
      who.textContent = tabLabel();
      var when = document.createElement('div');
      when.setAttribute('style', 'color:#8B93A5;margin-top:2px');
      when.textContent = clock();
      body.appendChild(head);
      body.appendChild(who);
      body.appendChild(when);
      card.appendChild(iconWrap);
      card.appendChild(body);
      document.body.appendChild(card);
      requestAnimationFrame(function () {
        card.style.opacity = '1';
        card.style.transform = 'translateX(-50%)';
      });
      setTimeout(function () {
        card.style.opacity = '0';
        card.style.transform = 'translateX(-50%) translateY(-6px)';
        setTimeout(function () {
          if (card.parentNode) { card.parentNode.removeChild(card); }
        }, 300);
      }, 3200);
    } else if (kind === 'watching') {
      setBanner('redhand agent is seeing your current tab');
    }
  }

  function clock() {
    var d = new Date();
    function p(n) { return n < 10 ? '0' + n : '' + n; }
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }

  /* Cursor SVG built via createElementNS — never innerHTML (Trusted Types). */
  function buildCursorSvg(size) {
    var SVG_NS = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('viewBox', '0 0 24 24');
    var path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', 'M4 2 L20 12 L12 13.5 L15.5 21 L13 22 L9.5 14.5 L4 19 Z');
    path.setAttribute('fill', '#FF3B4E');
    path.setAttribute('stroke', '#ffffff');
    path.setAttribute('stroke-width', '1.1');
    svg.appendChild(path);
    return svg;
  }

  function cursorMove(x, y) {
    ensureOverlay();
    var c = document.getElementById(CURSOR_ID);
    if (c) {
      c.style.transform = 'translate(' + (x - 2) + 'px,' + (y - 2) + 'px)';
      c.style.opacity = '1';
    }
  }

  function cursorClick(x, y) {
    cursorMove(x, y);
    var r = document.createElement('div');
    r.setAttribute('style', 'position:fixed;z-index:2147483646;pointer-events:none;'
      + 'left:' + (x - 15) + 'px;top:' + (y - 15) + 'px;width:30px;height:30px;'
      + 'border:2px solid #FF3B4E;border-radius:50%;opacity:.9;transition:all .35s ease-out');
    document.body.appendChild(r);
    requestAnimationFrame(function () {
      requestAnimationFrame(function () {
        r.style.transform = 'scale(2.2)';
        r.style.opacity = '0';
      });
    });
    setTimeout(function () {
      if (r.parentNode) { r.parentNode.removeChild(r); }
    }, 420);
  }

  function animatePath(points) {
    var t = 0;
    for (var i = 0; i < points.length; i++) {
      var p = points[i];
      t = t + (p[2] || 0);
      (function (x, y, at) {
        setTimeout(function () { cursorMove(x, y); }, at);
      })(p[0], p[1], t);
    }
  }

  /* Toast on the tab the USER is looking at (self-gated on visibility).
     Heartbeat model: every action re-invokes this; the toast stays visible
     during active work and fades only after the quiet period. */
  function showToast(line1, line2) {
    if (document.visibilityState !== 'visible') { return; }
    var root = document.body || document.documentElement;
    if (!root) { return; }
    var el = document.getElementById(TOAST_ID);
    if (!el) {
      el = document.createElement('div');
      el.id = TOAST_ID;
      el.setAttribute('style', 'position:fixed;bottom:16px;right:16px;z-index:2147483647;'
        + 'display:flex;align-items:center;gap:9px;padding:9px 14px 9px 12px;'
        + 'border-radius:4px;border:1px solid rgba(255,59,78,.45);border-left:3px solid #FF3B4E;'
        + 'box-shadow:0 8px 28px rgba(0,0,0,.55);pointer-events:none;max-width:400px;'
        + 'opacity:0;transform:translateY(8px);transition:opacity .25s ease,transform .25s ease;'
        + GLASS + 'font-size:11.5px;');
      var pulse = document.createElement('span');
      pulse.setAttribute('style', 'width:8px;height:8px;border-radius:50%;background:#FF3B4E;flex:0 0 auto');
      var body = document.createElement('div');
      var t1 = document.createElement('div');
      t1.className = 'rh-t1';
      var t2 = document.createElement('div');
      t2.className = 'rh-t2';
      t2.setAttribute('style', 'color:#8B93A5;margin-top:2px');
      body.appendChild(t1);
      body.appendChild(t2);
      el.appendChild(pulse);
      el.appendChild(body);
      root.appendChild(el);
    }
    el.querySelector('.rh-t1').textContent = line1;
    el.querySelector('.rh-t2').textContent = line2 || '';
    el.style.opacity = '1';
    el.style.transform = 'translateY(0)';
    if (el.__redhandToastTimer) { clearTimeout(el.__redhandToastTimer); }
    el.__redhandToastTimer = setTimeout(function () {
      el.style.opacity = '0';
      el.style.transform = 'translateY(8px)';
    }, 9000);
  }

  function hideOverlay() {
    var ids = [BANNER_ID, CURSOR_ID, CARD_ID, TOAST_ID];
    for (var i = 0; i < ids.length; i++) {
      var el = document.getElementById(ids[i]);
      if (el && el.parentNode) { el.parentNode.removeChild(el); }
    }
    return { done: true };
  }

  /* Screenshot masking: opaque covers over every visible credential field's
     rect so Page.captureScreenshot never ships secret values as pixels.
     Covers INPUT/TEXTAREA value rendering (including reveal-toggles) AND
     secret-shaped page-rendered text (copy chips, custom credential
     displays, code blocks) — the residual gap where text channels scrubbed
     the value but pixels still carried it. */
  var MASK_CLASS = 'redhand-secret-mask';

  /* Secret-shaped content: PEM blocks, token/provider shapes, or a long
     opaque dense blob. Shared by field detection and rendered-text masking. */
  function secretShaped(v) {
    if (!v) { return false; }
    if (PEM_PATTERN.test(v)) { return true; }
    if (TOKEN_SHAPE.test(v)) { return true; }
    var dense = v.replace(/\\s+/g, '');
    if (dense.length > 60 && /^[A-Za-z0-9_+=\\/.:@-]+$/.test(dense)) { return true; }
    if (v.length > 120 && !/\\s/.test(v)) { return true; }
    return false;
  }

  /* The element's own text nodes — not inherited text from descendants. */
  function ownText(el) {
    var text = '';
    var kids = el.childNodes;
    for (var i = 0; i < kids.length; i++) {
      if (kids[i].nodeType === 3) { text += String(kids[i].nodeValue || ''); }
    }
    return text;
  }

  /* Carrier tags for secret-shaped RENDERED text: the old list missed the
     wrappers dashboards actually render tokens in (td/th table cells,
     div/p toast and banner bodies, li rows, a/link chips, label text). */
  var CARRIER_SELECTOR = 'button, code, pre, span, div, p, td, th, li, a, label, strong, em, dt, dd, figcaption, blockquote, [contenteditable]';
  /* Global mask budget per call — bounds the walk on huge pages. */
  var MASK_BUDGET = 2000;

  function maskSecrets() {
    /* Walk EVERYTHING the snapshot walker can reach: the top document,
       every recorded shadow root (open AND closed — attachShadow is
       patched at install time), and every discovered same-origin frame
       document. Parity with snapshot redaction is the contract: if the
       text layer hides it, the pixel layer must hide it too. */
    var containers = piercedContainers();
    var added = 0;
    for (var c = 0; c < containers.length; c++) {
      added = added + maskContainer(containers[c], MASK_BUDGET - added);
      if (added >= MASK_BUDGET) { break; }
    }
    return { masked: added };
  }

  function maskContainer(root, budget) {
    var added = 0;
    var fields = root.querySelectorAll('input,textarea');
    for (var i = 0; i < fields.length && added < budget; i++) {
      var el = fields[i];
      if (!isSensitiveField(el) || !isVisible(el)) { continue; }
      added = added + drawMask(el);
    }
    var carriers = root.querySelectorAll(CARRIER_SELECTOR);
    var cap = carriers.length > budget - added ? budget - added : carriers.length;
    for (var j = 0; j < cap; j++) {
      var carrier = carriers[j];
      if (!isVisible(carrier) || maskedAncestor(carrier)) { continue; }
      var own = ownText(carrier);
      if (!own || !secretShaped(own)) { continue; }
      added = added + drawMask(carrier);
    }
    return added;
  }

  function maskedAncestor(el) {
    var parent = el.parentNode;
    for (var hops = 0; parent && hops < 50; hops++) {
      if (parent.className && String(parent.className).indexOf(MASK_CLASS) !== -1) { return true; }
      parent = parent.parentNode;
    }
    return false;
  }

  /* Masks live in the TOP document at TOP-viewport coordinates: elements
     inside same-origin frames get their frame offset composed (the same
     math liveRect uses); shadow-root elements report top-viewport rects
     directly. A mask inside the frame document would clip to the frame.
     Same-origin frames discovered after the latest walk are not in
     frameDocs yet — those are covered on the next walk, like the rest of
     the piercing state. */
  function drawMask(el) {
    var r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) { return 0; }
    var off = freshFrameOffset(el, { x: 0, y: 0 });
    var m = document.createElement('div');
    m.className = MASK_CLASS;
    m.setAttribute('style', 'position:fixed;z-index:2147483645;pointer-events:none;background:#111827;'
      + 'left:' + (r.left + off.x) + 'px;top:' + (r.top + off.y) + 'px;width:' + r.width + 'px;height:' + r.height + 'px');
    document.body.appendChild(m);
    return 1;
  }

    function unmask() {
    document.querySelectorAll('.' + MASK_CLASS).forEach(function (m) {
      if (m.parentNode) { m.parentNode.removeChild(m); }
    });
    return { done: true };
  }

  /* ---------- piercing state (shadow roots + same-origin iframes) ---------- */

  /* Every shadow root created after executor install — open AND closed.
     el.shadowRoot reveals open roots; closed roots are only visible here. */
  var shadowRoots = [];
  /* Nodes carrying data-redhand-id from the last snapshot (any tree). */
  var annotated = [];
  /* Same-origin frame documents discovered by the latest walk. */
  var frameDocs = [];
  /* Pierced frame owners: { doc, el } pairs for live offset recomputation. */
  var frameOwners = [];
  /* Element→offset registry entries from the latest walk (composed rects). */
  var walkOffsets = [];
  var piercing = { shadowRoots: 0, closedShadowRoots: 0, sameOriginFrames: 0, crossOriginFramesSkipped: 0 };
  var MAX_PIERCE_DEPTH = 24;
  var MAX_SHADOW_ROOTS = 500;
  var MAX_WALK_OFFSETS = 6000;

  /* Record every shadow root the page creates — including CLOSED roots, which
     el.shadowRoot can never reveal. addScriptToEvaluateOnNewDocument installs
     this before any page script runs, so the patch sees all of them. */
  function patchAttachShadow() {
    if (!window.Element || typeof Element.prototype.attachShadow !== 'function') { return; }
    var existing = Element.prototype.attachShadow;
    if (existing.__redhandPatch) {
      /* Executor re-evaluated in the same document: adopt the live registry. */
      shadowRoots = existing.__redhandPatch.roots;
      return;
    }
    var original = existing;
    var patched = function (init) {
      var root = original.call(this, init);
      try {
        if (root && shadowRoots.indexOf(root) === -1 && shadowRoots.length < MAX_SHADOW_ROOTS) {
          shadowRoots.push(root);
        }
      } catch (err) { /* recording must never alter page behavior */ }
      return root;
    };
    patched.__redhandPatch = { roots: shadowRoots };
    try {
      Element.prototype.attachShadow = patched;
    } catch (err) { /* prototype locked — open roots still pierce via el.shadowRoot */ }
  }

  function registeredRootOf(el) {
    var open = null;
    try { open = el.shadowRoot; } catch (err) { open = null; }
    if (open) { return open; }
    for (var i = 0; i < shadowRoots.length; i++) {
      if (shadowRoots[i].host === el) { return shadowRoots[i]; }
    }
    return null;
  }

  function rootIsLive(root) {
    try { return !root.host || root.host.isConnected !== false; } catch (err) { return false; }
  }

  /* Cross-document-safe computed style (iframe elements live in another realm). */
  function styleOf(el) {
    var win = window;
    try {
      if (el.ownerDocument && el.ownerDocument.defaultView) { win = el.ownerDocument.defaultView; }
      return win.getComputedStyle(el);
    } catch (err) { return null; }
  }

  function rememberFrameDoc(doc) {
    if (frameDocs.indexOf(doc) === -1) { frameDocs.push(doc); }
  }

  function rememberFrameOwner(doc, el) {
    for (var i = 0; i < frameOwners.length; i++) {
      if (frameOwners[i].doc === doc) { return; }
    }
    frameOwners.push({ doc: doc, el: el });
  }

  /* Top document + live shadow roots + discovered same-origin frame docs. */
  function piercedContainers() {
    var out = [document];
    for (var i = 0; i < shadowRoots.length; i++) {
      if (rootIsLive(shadowRoots[i])) { out.push(shadowRoots[i]); }
    }
    for (var j = 0; j < frameDocs.length; j++) {
      if (frameDocs[j].documentElement) { out.push(frameDocs[j]); }
    }
    return out;
  }

  /* ---------- element discovery ---------- */

  function isVisible(el) {
    var cs = styleOf(el);
    if (!cs) { return false; }
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') { return false; }
    var r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) { return false; }
    return true;
  }

  function inViewport(r) {
    return r.right > 0 && r.bottom > 0 && r.left < window.innerWidth && r.top < window.innerHeight;
  }

  function isClickable(el) {
    var tag = el.tagName.toUpperCase();
    if (CLICKABLE_TAGS[tag]) { return true; }
    var role = el.getAttribute('role');
    if (role && CLICKABLE_ROLES[role.toLowerCase()]) { return true; }
    if (el.hasAttribute('onclick') || el.hasAttribute('jsaction') || el.hasAttribute('ng-click')) { return true; }
    if (el.isContentEditable) { return true; }
    var cs = styleOf(el);
    if (cs && cs.cursor === 'pointer') { return true; }
    var ti = el.getAttribute('tabindex');
    if (ti !== null && ti !== '' && Number(ti) >= 0) { return true; }
    return false;
  }

  /* Composed viewport-space rect for a walk record (frame elements carry the
     iframe's offset so coordinates are directly dispatchable at top level).
     Computed lazily once per record — a snapshot pass never mutates layout,
     so the rect stays valid for pruning, viewport filtering and indexing. */
  function rectOf(rec) {
    if (rec.rect === undefined) {
      var r = rec.el.getBoundingClientRect();
      rec.rect = {
        left: r.left + rec.ox,
        top: r.top + rec.oy,
        right: r.right + rec.ox,
        bottom: r.bottom + rec.oy,
        width: r.width,
        height: r.height
      };
    }
    return rec.rect;
  }

  function roundedRect(r) {
    return {
      x: Math.round(r.left * 100) / 100,
      y: Math.round(r.top * 100) / 100,
      width: Math.round(r.width * 100) / 100,
      height: Math.round(r.height * 100) / 100
    };
  }

  function visitElement(el, offset, depth, ctx, out) {
    if (!el || !el.tagName) { return; }
    if (walkOffsets.length < MAX_WALK_OFFSETS) {
      walkOffsets.push({ el: el, ox: offset.x, oy: offset.y });
    }
    var tag = el.tagName.toUpperCase();
    if (tag === 'IFRAME') {
      visitFrame(el, offset, depth, out);
      return;
    }
    var root = registeredRootOf(el);
    if (root && rootIsLive(root)) {
      piercing.shadowRoots = piercing.shadowRoots + 1;
      if (root.mode === 'closed') { piercing.closedShadowRoots = piercing.closedShadowRoots + 1; }
      walkContainer(root, offset, depth + 1, { inShadow: 1, inFrame: ctx.inFrame }, out);
    }
    var canHost = !BLACKLIST[tag];
    if (canHost) {
      var clickable = isClickable(el);
      var isImg = tag === 'IMG';
      var eligible = clickable || (isImg && el.offsetWidth >= IMG_MIN_SIZE && el.offsetHeight >= IMG_MIN_SIZE);
      if (eligible && isVisible(el) && out.length < COLLECT_CAP) {
        out.push({
          el: el,
          ox: offset.x,
          oy: offset.y,
          inShadow: ctx.inShadow ? true : false,
          inFrame: ctx.inFrame ? true : false
        });
      }
    }
    /* ALWAYS descend into light-DOM children — slot-projected content and
       interactive grandchildren live under non-candidate containers too. */
    if (canHost && out.length < COLLECT_CAP) {
      walkContainer(el, offset, depth + 1, ctx, out);
    }
  }

  function visitFrame(el, offset, depth, out) {
    if (depth > MAX_PIERCE_DEPTH) { return; }
    var doc = null;
    try { doc = el.contentDocument; } catch (err) { doc = null; }
    /* Cross-origin frames yield null (or throw) — skipped safely, counted. */
    if (!doc || !doc.documentElement) {
      piercing.crossOriginFramesSkipped = piercing.crossOriginFramesSkipped + 1;
      return;
    }
    piercing.sameOriginFrames = piercing.sameOriginFrames + 1;
    rememberFrameDoc(doc);
    rememberFrameOwner(doc, el);
    var r = el.getBoundingClientRect();
    var childOffset = { x: offset.x + r.left, y: offset.y + r.top };
    walkContainer(doc, childOffset, depth + 1, { inShadow: 0, inFrame: 1 }, out);
  }

  function walkContainer(container, offset, depth, ctx, out) {
    if (depth > MAX_PIERCE_DEPTH) { return; }
    var kids = null;
    try { kids = container.children; } catch (err) { kids = null; }
    if (!kids) { return; }
    for (var i = 0; i < kids.length; i++) {
      if (out.length >= COLLECT_CAP) { return; }
      visitElement(kids[i], offset, depth, ctx, out);
    }
  }

  function collectCandidates() {
    var out = [];
    piercing.shadowRoots = 0;
    piercing.closedShadowRoots = 0;
    piercing.sameOriginFrames = 0;
    piercing.crossOriginFramesSkipped = 0;
    walkOffsets = [];
    frameDocs = [];
    frameOwners = [];
    var root = document.body || document.documentElement;
    if (root) {
      walkContainer(root, { x: 0, y: 0 }, 0, { inShadow: 0, inFrame: 0 }, out);
    }
    return out;
  }

  function pruneOverlap(els) {
    if (els.length <= 1 || els.length > MAX_CANDIDATES) { return els; }
    var rects = [];
    var areas = [];
    var dropped = [];
    for (var i = 0; i < els.length; i++) {
      var r = rectOf(els[i]);
      rects.push(r);
      areas.push(r.width * r.height);
      dropped.push(false);
    }
    for (var a = 0; a < els.length; a++) {
      for (var b = a + 1; b < els.length; b++) {
        if (dropped[a] || dropped[b]) { continue; }
        var r1 = rects[a], r2 = rects[b];
        var ix = Math.min(r1.right, r2.right) - Math.max(r1.left, r2.left);
        var iy = Math.min(r1.bottom, r2.bottom) - Math.max(r1.top, r2.top);
        if (ix <= 0 || iy <= 0) { continue; }
        var inter = ix * iy;
        var minArea = Math.min(areas[a], areas[b]);
        if (minArea <= 0) { continue; }
        if (inter / minArea > OVERLAP_RATIO) {
          var aTag = els[a].el.tagName.toUpperCase();
          var bTag = els[b].el.tagName.toUpperCase();
          var aTagged = !!CLICKABLE_TAGS[aTag];
          var bTagged = !!CLICKABLE_TAGS[bTag];
          if (aTagged !== bTagged) {
            if (aTagged) { dropped[b] = true; } else { dropped[a] = true; }
          } else if (areas[a] >= areas[b]) { dropped[a] = true; } else { dropped[b] = true; }
        }
      }
    }
    var kept = [];
    for (var k = 0; k < els.length; k++) {
      if (!dropped[k]) { kept.push(els[k]); }
    }
    return kept;
  }

  var SENSITIVE_HINTS = /token|api[-_]?key|apikey|secret|password|passwd|pwd|pass|credential|auth|authz|bearer|session|sess|sid|cookie|jwt|otp|one[-_]?time|nonce|sig|signature|refresh|private[-_]?key/i;
  var PEM_PATTERN = /-----BEGIN[A-Z ]*PRIVATE KEY-----|-----BEGIN [A-Z ]+-----/i;
  var TOKEN_SHAPE = /ghp_[A-Za-z0-9_]{20,}|gho_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-ant-[A-Za-z0-9_-]{20,}|sk-[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|xox[abprs]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{8,}[.][A-Za-z0-9_-]{8,}[.][A-Za-z0-9_-]{8,}/;

  /* Credential-field detection: password inputs, fields whose name/id/
     placeholder/aria/autocomplete suggest secrets, and secret-looking
     content (PEM blocks, long opaque blobs). Redaction applies to VALUES
     only — the agent still sees that a credential field exists, which is
     what it needs to operate, but never the value itself. */
  function isSensitiveField(el) {
    if (el.tagName === 'INPUT' && el.type === 'password') { return true; }
    if (el.getAttribute && el.getAttribute('autocomplete') === 'one-time-code') { return true; }
    var hay = [el.name, el.id, el.getAttribute('placeholder'), el.getAttribute('aria-label'), el.getAttribute('autocomplete')].join(' ');
    if (SENSITIVE_HINTS.test(hay)) { return true; }
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT' || el.isContentEditable) {
      var v = el.isContentEditable ? String(el.textContent || '') : String(el.value || '');
      if (secretShaped(v)) { return true; }
    }
    return false;
  }

  var REDACTED = '[REDACTED credential field]';

  function visibleText(el) {
    var tag = el.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      if (isSensitiveField(el)) { return REDACTED; }
      if (tag === 'INPUT' && el.type === 'password') { return 'password field'; }
      return String(el.value || '');
    }
    var text = el.textContent || '';
    text = text.replace(/\\s+/g, ' ').trim();
    /* Non-input widgets can carry secrets too (contenteditable pseudo-fields,
       role=textbox, copy chips, labelled divs) — scrub before truncation. */
    if (secretShaped(text)) { return REDACTED; }
    if (text.length > TEXT_LIMIT) { text = text.slice(0, TEXT_LIMIT) + '...'; }
    return text;
  }

  function describe(el) {
    var tag = el.tagName.toLowerCase();
    var id = el.id ? '#' + el.id : '';
    var cls = typeof el.className === 'string' && el.className
      ? '.' + el.className.split(/\\s+/).slice(0, 3).join('.')
      : '';
    var role = el.getAttribute('role') ? '[role=' + el.getAttribute('role') + ']' : '';
    var text = visibleText(el);
    return '<' + tag + id + cls + role + '>' + (text ? ' ' + text : '');
  }

  function snapshot() {
    ensureOverlay();
    patchAttachShadow();
    var cands = collectCandidates();
    cands = pruneOverlap(cands);
    var filtered = [];
    for (var i = 0; i < cands.length; i++) {
      var r = rectOf(cands[i]);
      if (!inViewport(r)) { continue; }
      filtered.push(cands[i]);
      if (filtered.length >= MAX_CANDIDATES) { break; }
    }
    clearAnnotations();
    registry = {};
    offsets = {};
    var out = [];
    var index = 1;
    for (var j = 0; j < filtered.length; j++) {
      var rec = filtered[j];
      var el = rec.el;
      el.setAttribute(INDEX_ATTR, String(index));
      annotated.push(el);
      registry[index] = el;
      offsets[index] = { x: rec.ox, y: rec.oy };
      var role = el.getAttribute('role') || implicitRole(el) || '';
      var entry = {
        index: index,
        tag: el.tagName.toLowerCase(),
        role: role || undefined,
        text: visibleText(el) || undefined,
        ariaLabel: (el.getAttribute('aria-label') || '').slice(0, 200) || undefined,
        placeholder: (el.getAttribute('placeholder') || '').slice(0, 200) || undefined,
        href: el.tagName === 'A' ? scrubHref(el.getAttribute('href')) || undefined : undefined,
        disabled: el.disabled === true ? true : undefined,
        inShadow: rec.inShadow ? true : undefined,
        inFrame: rec.inFrame ? true : undefined,
        rect: roundedRect(rectOf(rec))
      };
      out.push(entry);
      index = index + 1;
    }
    nextFreshIndex = index;
    /* Visibility announcement rides on the snapshot call itself — one fewer
       Runtime.evaluate round trip per snapshot (same self-gated behavior). */
    announce('viewed');
    return { elements: out, piercing: piercingReport(), tampered: tampered };
  }

  function piercingReport() {
    return {
      shadowRoots: piercing.shadowRoots,
      closedShadowRoots: piercing.closedShadowRoots,
      sameOriginFrames: piercing.sameOriginFrames,
      crossOriginFramesSkipped: piercing.crossOriginFramesSkipped
    };
  }

  function clearAnnotations() {
    for (var i = 0; i < annotated.length; i++) {
      try { annotated[i].removeAttribute(INDEX_ATTR); } catch (err) { /* detached node */ }
    }
    annotated = [];
  }

  /* Magic-link/tokened hrefs never leave the page unscrubbed. */
  function scrubHref(href) {
    if (!href) { return href; }
    return String(href).replace(/([?&](?:token|api[-_]?key|apikey|secret|access[-_]?token|refresh[-_]?token|session[-_]?id|sid|auth|password|sig(?:nature)?)=)[^&]*/gi, '$1[REDACTED]');
  }

  /* Element lookup reads the CLOSURE registry, not the DOM attribute — a
     page cannot reassign what an index points to between snapshot and click
     (TOCTOU/attribute-reassignment defense). The attribute is kept for
     debugging only. */
  function element(i) {
    var n = Number(i);
    if (!isFinite(n) || n < 1) { return null; }
    return registry[n] || null;
  }

  /* Fresh viewport offset for an element that lives inside same-origin
     frames: the snapshot-time walk offsets go stale the moment any scroll
     position changes, so click/type coordinates must recompute the frame
     chain at call time. The chain resolves through the frame owners the
     last snapshot pierced; an unresolvable link falls back to the
     snapshot-time offset. Cross-origin frames never reach here — the
     executor only registers elements it could pierce. */
  function freshFrameOffset(el, fallback) {
    var ox = 0;
    var oy = 0;
    var doc = el.ownerDocument;
    while (doc && doc !== document) {
      var owner = null;
      for (var k = 0; k < frameOwners.length; k++) {
        if (frameOwners[k].doc === doc) { owner = frameOwners[k].el; break; }
      }
      if (!owner) { return fallback || { x: 0, y: 0 }; }
      var r = owner.getBoundingClientRect();
      ox = ox + r.left;
      oy = oy + r.top;
      doc = owner.ownerDocument;
    }
    return { x: ox, y: oy };
  }

  function liveRect(i) {
    var el = element(i);
    if (!el) { return { rect: null }; }
    /* Stale index after navigation/DOM removal: a detached element reports a
       0x0 rect — surface null so the driver raises NOT_ATTACHED instead of
       clicking the top-left corner. */
    if (el.isConnected === false) { return { rect: null }; }
    var r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) { return { rect: null }; }
    var off = freshFrameOffset(el, offsets[i]);
    return { rect: {
      x: Math.round((r.left + off.x) * 100) / 100,
      y: Math.round((r.top + off.y) * 100) / 100,
      width: Math.round(r.width * 100) / 100,
      height: Math.round(r.height * 100) / 100
    } };
  }

  function focus(i) {
    var el = element(i);
    if (!el || typeof el.focus !== 'function') { return { ok: false }; }
    el.focus();
    return { ok: document.activeElement === el };
  }

  function scrollIntoView(i) {
    var el = element(i);
    if (!el) { return { done: false }; }
    try {
      if (typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ block: 'center', behavior: 'instant' });
      }
      /* The element may live inside an iframe — bring the frame itself into
         the parent viewport too, or the composed rect still points offscreen. */
      var win = el.ownerDocument && el.ownerDocument.defaultView;
      if (win && win !== window && win.frameElement && win.frameElement.scrollIntoView) {
        win.frameElement.scrollIntoView({ block: 'center', behavior: 'instant' });
      }
    } catch (err) {
      return { done: false };
    }
    return { done: true };
  }

  function selectOption(i, value) {
    var el = element(i);
    if (!el || el.tagName !== 'SELECT') { return { ok: false }; }
    el.value = value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { ok: true };
  }

  function clear() {
    clearAnnotations();
    return { done: true };
  }

  /* ---------- file upload support (browser_upload) ---------- */

  /* Flag the indexed element as the upload target and re-assert its
     data-redhand-id attribute so the driver can find the DOM node from
     CDP's DOM domain (DOM.querySelector) for DOM.setFileInputFiles. */
  function markUpload(i) {
    var el = element(i);
    if (!el) { return { ok: false, error: 'no element at index ' + i }; }
    var tag = el.tagName ? el.tagName.toUpperCase() : '';
    var type = tag === 'INPUT' ? String(el.type || '').toLowerCase() : '';
    if (tag !== 'INPUT' || type !== 'file') {
      return { ok: false, error: 'index ' + i + ' is not a file input (<' + tag.toLowerCase() + (type ? ' type=' + type : '') + '>)' };
    }
    try { el.setAttribute(INDEX_ATTR, String(i)); } catch (err) { /* attribute-locked page */ }
    return { ok: true, isFile: true };
  }

  /* Fire input+change after DOM.setFileInputFiles — framework bindings
     (React/Vue) listen for change; CDP sets files without user events. */
  function fireChange(i) {
    var el = element(i);
    if (!el) { return { ok: false }; }
    try {
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } catch (err) { return { ok: false }; }
    return { ok: true };
  }

  /* ---------- fuzzy element resolution (browser_act) ---------- */

  /* Score every CURRENTLY indexed element against a text query — exact
     visible-text match first, then aria-label, then prefix, then substring.
     Returns ranked candidates so the driver can act on a unique hit or
     surface an ambiguity instead of guessing. */
  function resolveElement(query) {
    var q = String(query.text || '').trim().toLowerCase();
    if (!q) { return { matches: [] }; }
    var out = [];
    for (var key in registry) {
      var el = registry[key];
      var text = visibleText(el) || '';
      var aria = (el.getAttribute && el.getAttribute('aria-label')) || '';
      var placeholder = (el.getAttribute && el.getAttribute('placeholder')) || '';
      var lowerText = text.toLowerCase();
      var lowerAria = String(aria).toLowerCase();
      var lowerPlaceholder = String(placeholder).toLowerCase();
      var score = 0;
      if (lowerText === q) { score = 100; }
      else if (lowerAria === q) { score = 95; }
      else if (lowerText.indexOf(q) === 0) { score = 80; }
      else if (lowerAria.indexOf(q) === 0) { score = 75; }
      else if (lowerPlaceholder === q) { score = 70; }
      else if (lowerText.indexOf(q) !== -1) { score = 60; }
      else if (lowerAria.indexOf(q) !== -1) { score = 55; }
      else if (lowerPlaceholder.indexOf(q) !== -1) { score = 50; }
      if (score > 0) {
        out.push({ index: Number(key), tag: el.tagName.toLowerCase(), text: text.slice(0, 80), ariaLabel: String(aria).slice(0, 80) || undefined, score: score });
      }
    }
    out.sort(function (a, b) { return b.score - a.score || a.index - b.index; });
    return { matches: out.slice(0, 8) };
  }

  /* ---------- form field matching (browser_fill) ---------- */

  var SKIP_FILL_TYPES = { hidden: 1, file: 1, button: 1, submit: 1, reset: 1, image: 1 };

  /* Fill matches VISIBLE form fields only — invisible fields cannot take
     trusted typed input (focus() is a no-op on display:none), so filling
     them would silently do nothing. Hidden token fields belong to
     browser_evaluate, deliberately. */
  function collectFormFields() {
    var out = [];
    for (var i = 0; i < walkOffsets.length; i++) {
      var el = walkOffsets[i].el;
      var tag = el.tagName ? el.tagName.toUpperCase() : '';
      if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') { continue; }
      if (tag === 'INPUT' && SKIP_FILL_TYPES[String(el.type || '').toLowerCase()]) { continue; }
      if (!isVisible(el)) { continue; }
      out.push(el);
      if (out.length >= 500) { break; }
    }
    return out;
  }

  function labelTextOf(el) {
    var id = el.id;
    if (id) {
      try {
        var labels = (el.ownerDocument || document).querySelectorAll('label[for="' + String(id).replace(/"/g, '') + '"]');
        if (labels.length > 0) { return String(labels[0].textContent || '').trim(); }
      } catch (err) { /* malformed id — fall through */ }
    }
    var node = el;
    for (var i = 0; i < 4 && node; i++) {
      node = node.parentElement;
      if (node && node.tagName === 'LABEL') { return String(node.textContent || '').trim(); }
    }
    return '';
  }

  function fieldMatchKeys(el) {
    return [
      { key: 'label', value: labelTextOf(el) },
      { key: 'aria-label', value: el.getAttribute('aria-label') || '' },
      { key: 'name', value: el.getAttribute('name') || el.name || '' },
      { key: 'id', value: el.id || '' },
      { key: 'placeholder', value: el.getAttribute('placeholder') || '' }
    ];
  }

  function indexOfElement(el) {
    for (var key in registry) {
      if (registry[key] === el) { return Number(key); }
    }
    for (var j = 0; j < walkOffsets.length; j++) {
      if (walkOffsets[j].el === el) {
        var idx = nextFreshIndex;
        nextFreshIndex = nextFreshIndex + 1;
        registry[idx] = el;
        offsets[idx] = { x: walkOffsets[j].ox, y: walkOffsets[j].oy };
        return idx;
      }
    }
    return null;
  }

  function radioGroupOf(matches) {
    var name = matches[0].field.getAttribute('name') || '';
    for (var i = 0; i < matches.length; i++) {
      if ((matches[i].field.getAttribute('name') || '') !== name) { return null; }
    }
    return name;
  }

  function fieldRecord(request, field, matchedBy) {
    var idx = indexOfElement(field);
    if (idx === null) {
      return { request: request, ok: false, error: 'matched field is unreachable for input' };
    }
    var rec = {
      request: request,
      ok: true,
      index: idx,
      matchedBy: matchedBy,
      tag: field.tagName.toLowerCase(),
      fieldType: field.tagName === 'INPUT' ? String(field.type || 'text') : field.tagName.toLowerCase()
    };
    if (field.tagName === 'INPUT' && rec.fieldType === 'checkbox') { rec.checked = field.checked === true; }
    return rec;
  }

  /* Match one fill request against the visible field inventory. Radios are
     group-resolved: several radios sharing a name + label match collapse to
     the one whose value equals the requested value. */
  function matchOneField(request, ri, fields) {
    if (typeof request.index === 'number') {
      var byIndex = element(request.index);
      if (!byIndex) { return { request: ri, ok: false, error: 'no element at index ' + request.index }; }
      var it = byIndex.tagName.toUpperCase();
      if (it !== 'INPUT' && it !== 'TEXTAREA' && it !== 'SELECT') {
        return { request: ri, ok: false, error: 'index ' + request.index + ' is not a form field (< ' + byIndex.tagName.toLowerCase() + '>)' };
      }
      return fieldRecord(ri, byIndex, 'index');
    }
    var q = String(request.field === undefined ? '' : request.field).trim().toLowerCase();
    if (!q) { return { request: ri, ok: false, error: 'fill request needs "field" or "index"' }; }
    var exact = [];
    var partial = [];
    for (var f = 0; f < fields.length; f++) {
      var keys = fieldMatchKeys(fields[f]);
      var best = null;
      for (var k = 0; k < keys.length; k++) {
        var value = String(keys[k].value || '').trim().toLowerCase();
        if (!value) { continue; }
        if (value === q) { best = { field: fields[f], key: keys[k].key }; break; }
        if (value.indexOf(q) !== -1 && best === null) { best = { field: fields[f], key: keys[k].key + '~contains' }; }
      }
      if (!best) { continue; }
      if (best.key.indexOf('~contains') !== -1) { partial.push(best); } else { exact.push(best); }
    }
    var pool = exact.length > 0 ? exact : partial;
    var suffix = exact.length > 0 ? '' : '~contains';
    if (pool.length === 0) {
      return { request: ri, ok: false, error: 'no visible field matches "' + q + '" (searched label, aria-label, name, id, placeholder)' };
    }
    var allRadios = true;
    for (var m = 0; m < pool.length; m++) {
      if (!(pool[m].field.tagName === 'INPUT' && String(pool[m].field.type).toLowerCase() === 'radio')) { allRadios = false; break; }
    }
    if (pool.length > 1 && allRadios) {
      var groupName = radioGroupOf(pool);
      if (groupName !== null) {
        for (var g = 0; g < pool.length; g++) {
          if (String(pool[g].field.value) === String(request.value)) {
            return fieldRecord(ri, pool[g].field, 'radio-group:' + groupName);
          }
        }
        return { request: ri, ok: false, error: 'no radio option with value "' + String(request.value) + '" in group "' + groupName + '"' };
      }
    }
    if (pool.length > 1) {
      return { request: ri, ok: false, error: 'ambiguous: ' + pool.length + ' fields match "' + q + '" — use explicit indices' };
    }
    var chosen = pool[0];
    if (chosen.field.tagName === 'INPUT' && String(chosen.field.type).toLowerCase() === 'radio' && String(chosen.field.value) !== String(request.value)) {
      return { request: ri, ok: false, error: 'radio value mismatch: field value is "' + String(chosen.field.value) + '", request wants "' + String(request.value) + '"' };
    }
    return fieldRecord(ri, chosen.field, chosen.key.replace('~contains', '') + suffix);
  }

  function findFields(requests) {
    collectCandidates();
    var fields = collectFormFields();
    var matches = [];
    for (var i = 0; i < requests.length; i++) {
      matches.push(matchOneField(requests[i] || {}, i, fields));
    }
    return { matches: matches };
  }

  /* ---------- structured extraction (browser_extract) ---------- */

  function cellText(node) {
    var t = String(node.textContent || '').replace(/\\s+/g, ' ').trim();
    if (PEM_PATTERN.test(t) || TOKEN_SHAPE.test(t)) { return REDACTED; }
    var dense = t.replace(/\\s+/g, '');
    if (dense.length > 60 && /^[A-Za-z0-9_+=\\/.:@-]+$/.test(dense)) { return REDACTED; }
    return t.slice(0, 200);
  }

  function tableOf(table) {
    var all = [];
    var rows = table.rows || table.querySelectorAll('tr');
    for (var i = 0; i < rows.length; i++) { all.push(rows[i]); }
    var headerRow = null;
    try {
      var thead = table.tHead || table.querySelector('thead');
      if (thead) {
        var hrows = thead.rows || thead.querySelectorAll('tr');
        if (hrows.length > 0) { headerRow = hrows[0]; }
      }
      if (!headerRow && all.length > 0 && all[0].cells && all[0].cells.length > 0 && all[0].cells[0].tagName === 'TH') {
        headerRow = all[0];
      }
    } catch (err) { headerRow = null; }
    var headers = [];
    if (headerRow) {
      for (var h = 0; h < headerRow.cells.length; h++) { headers.push(cellText(headerRow.cells[h])); }
    }
    var outRows = [];
    for (var r = 0; r < all.length; r++) {
      if (all[r] === headerRow) { continue; }
      var cells = [];
      for (var c = 0; c < all[r].cells.length; c++) { cells.push(cellText(all[r].cells[c])); }
      if (headers.length > 0) {
        var obj = {};
        for (var k = 0; k < headers.length; k++) { obj[headers[k] || 'col' + k] = cells[k] !== undefined ? cells[k] : ''; }
        outRows.push(obj);
      } else {
        outRows.push(cells);
      }
      if (outRows.length >= 500) { break; }
    }
    if (headers.length > 0) { return { headers: headers, rows: outRows }; }
    return { rows: outRows };
  }

  /* One interactive "card" as a field map: element text + its form controls
     (credential values redacted, same policy as snapshots). When the element
     itself is a form control, its own entry is included. */
  function fieldMapOf(el) {
    var record = { tag: el.tagName.toLowerCase() };
    var text = visibleText(el);
    if (text) { record['text'] = text; }
    var role = el.getAttribute('role') || implicitRole(el) || '';
    if (role) { record['role'] = role; }
    if (el.tagName === 'A' && el.getAttribute('href')) { record['href'] = scrubHref(el.getAttribute('href')); }
    var links = [];
    try { links = el.querySelectorAll('a[href]'); } catch (err) { links = []; }
    var linkCount = Math.min(links.length, el.tagName === 'A' ? 0 : 3);
    for (var li2 = 0; li2 < linkCount; li2++) {
      var key2 = li2 === 0 ? 'href' : 'href:' + (li2 + 1);
      record[key2] = scrubHref(links[li2].getAttribute('href'));
    }
    var fields = [];
    try { fields = el.querySelectorAll('input,textarea,select'); } catch (err) { fields = []; }
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') {
      fields = [el].concat(Array.prototype.slice.call(fields));
    }
    for (var i = 0; i < fields.length; i++) {
      var f = fields[i];
      if (f.tagName === 'INPUT' && SKIP_FILL_TYPES[String(f.type || '').toLowerCase()]) { continue; }
      var key = f.name || f.getAttribute('aria-label') || f.getAttribute('placeholder') || f.id
        || f.tagName.toLowerCase() + (f.tagName === 'INPUT' && f.type ? ':' + f.type : '');
      var value;
      if (isSensitiveField(f)) {
        value = REDACTED;
      } else if (f.tagName === 'SELECT' && f.selectedOptions && f.selectedOptions.length > 0) {
        value = String(f.selectedOptions[0].textContent || '').trim();
      } else {
        value = String(f.value || '');
      }
      record[String(key).slice(0, 80)] = value.slice(0, 200);
    }
    return record;
  }

  function queryAllScoped(selector, anchor) {
    var containers;
    if (anchor) {
      containers = [anchor];
      var root = registeredRootOf(anchor);
      if (root && rootIsLive(root)) { containers.push(root); }
    } else {
      containers = piercedContainers();
    }
    var out = [];
    var capped = false;
    for (var i = 0; i < containers.length; i++) {
      var found;
      try { found = containers[i].querySelectorAll(selector); } catch (err) {
        return { error: 'invalid selector: ' + selector };
      }
      for (var j = 0; j < found.length; j++) {
        out.push(found[j]);
        if (out.length >= COLLECT_CAP) { capped = true; break; }
      }
      if (capped) { break; }
    }
    return { nodes: out, capped: capped };
  }

  function extract(spec) {
    spec = spec || {};
    var selector = typeof spec.selector === 'string' ? spec.selector : '';
    var anchorEl = null;
    if (spec.anchorIndex !== undefined && spec.anchorIndex !== null) {
      anchorEl = element(spec.anchorIndex);
      if (!anchorEl) { return { error: 'no element at anchor index ' + spec.anchorIndex }; }
    }
    if (!selector && !anchorEl) { return { error: 'extract needs a selector or an anchorIndex' }; }
    collectCandidates();
    if (anchorEl && !selector) {
      return { selector: '', matched: 1, truncated: false, tables: [], records: [fieldMapOf(anchorEl)] };
    }
    var limit = typeof spec.limit === 'number' && spec.limit > 0 ? Math.min(spec.limit, 1000) : 200;
    var q = queryAllScoped(selector, anchorEl);
    if (q.error) { return q; }
    var tables = [];
    var records = [];
    var matched = 0;
    for (var i = 0; i < q.nodes.length && matched < limit; i++) {
      if (q.nodes[i].tagName === 'TABLE') { tables.push(tableOf(q.nodes[i])); }
      else { records.push(fieldMapOf(q.nodes[i])); }
      matched = matched + 1;
    }
    return { selector: selector, matched: matched, truncated: q.nodes.length > matched, tables: tables, records: records };
  }

  /* ---------- condition checks (browser_await) ---------- */

  function piercedHasText(text) {
    var containers = piercedContainers();
    for (var i = 0; i < containers.length; i++) {
      if (containerTextOf(containers[i]).indexOf(text) !== -1) { return true; }
    }
    return false;
  }

  /* Document.textContent is null per spec — read the body for documents. */
  function containerTextOf(container) {
    try {
      if (container.body) { return container.body.textContent || ''; }
      return container.textContent || '';
    } catch (err) { return ''; }
  }

  function checkAwait(spec) {
    spec = spec || {};
    var out = { url: String(window.location.href || '') };
    if (typeof spec.text === 'string') { out.textPresent = piercedHasText(spec.text); }
    if (typeof spec.gone === 'string') { out.textGone = !piercedHasText(spec.gone); }
    if (typeof spec.selector === 'string') {
      var q = queryAllScoped(spec.selector, null);
      if (q.error) { out.selectorCount = 0; out.selectorError = q.error; }
      else { out.selectorCount = q.nodes.length; }
    }
    return out;
  }

  /* ---------- DOM-level click fallback (occluded/background tabs) ---------- */

  /* Trusted input dispatch can time out when the operated tab is occluded or
     in a background window. This fallback clicks at the DOM level instead:
     not isTrusted, but enough for most UIs — the driver surfaces it. */
  function domClick(i) {
    var el = element(i);
    if (!el) { return { ok: false, error: 'no element at index ' + i }; }
    try {
      if (typeof el.scrollIntoView === 'function') { el.scrollIntoView({ block: 'center', behavior: 'instant' }); }
      if (typeof el.focus === 'function') { el.focus(); }
    } catch (err) { /* non-focusable targets are fine */ }
    var doc = el.ownerDocument || document;
    var win = doc.defaultView || window;
    var Ctor = win.MouseEvent || window.MouseEvent;
    var ev = new Ctor('click', { bubbles: true, cancelable: true });
    try {
      el.dispatchEvent(ev);
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err) };
    }
    return { ok: true, defaultPrevented: ev.defaultPrevented === true };
  }

  /* ---------- screenshot highlight ---------- */

  var HIGHLIGHT_ID = 'redhand-highlight-overlay';

  function highlight(i) {
    var pos = liveRect(i);
    if (!pos.rect) { return { done: false }; }
    unhighlight();
    var d = document.createElement('div');
    d.id = HIGHLIGHT_ID;
    d.setAttribute('style', 'position:fixed;z-index:2147483644;pointer-events:none;'
      + 'left:' + (pos.rect.x - 3) + 'px;top:' + (pos.rect.y - 3) + 'px;'
      + 'width:' + (pos.rect.width + 6) + 'px;height:' + (pos.rect.height + 6) + 'px;'
      + 'border:2px solid #FF3B4E;border-radius:3px;box-shadow:0 0 0 2px rgba(255,59,78,.35)');
    (document.body || document.documentElement).appendChild(d);
    return { done: true, rect: pos.rect };
  }

  function unhighlight() {
    var el = document.getElementById(HIGHLIGHT_ID);
    if (el && el.parentNode) { el.parentNode.removeChild(el); }
    return { done: true };
  }

  /* Poison-proof install: defineProperty replaces any page-set accessor and
     survives page reassignment attempts (writable:false). A page that locked
     the property non-configurable trips the tampered flag — the driver
     surfaces it instead of silently operating on forged data. */
  var API = {
    version: '4.3.1',
    snapshot: snapshot,
    element: element,
    liveRect: liveRect,
    focus: focus,
    scrollIntoView: scrollIntoView,
    selectOption: selectOption,
    clear: clear,
    describe: describe,
    findFields: findFields,
    extract: extract,
    checkAwait: checkAwait,
    domClick: domClick,
    markUpload: markUpload,
    fireChange: fireChange,
    resolveElement: resolveElement,
    highlight: highlight,
    unhighlight: unhighlight,
    tagOf: function (i) {
      var el = element(i);
      return el ? el.tagName.toLowerCase() : '';
    },
    cursorMove: cursorMove,
    cursorClick: cursorClick,
    animatePath: animatePath,
    hideOverlay: hideOverlay,
    maskSecrets: maskSecrets,
    unmask: unmask,
    ensureOverlay: ensureOverlay,
    showToast: showToast,
    announce: announce,
    tabLabel: tabLabel,
    isTampered: function () { return tampered; }
  };
  /* Install-time piercing patch: from this moment (document start) every
     shadow root the page creates is recorded — open and closed. */
  patchAttachShadow();

  try {
    Object.defineProperty(window, '__redhand', { value: API, writable: false, configurable: true });
  } catch (err) {
    try { window.__redhand = API; } catch (err2) { tampered = true; }
    if (window.__redhand !== API) { tampered = true; }
  }
})();
`;
