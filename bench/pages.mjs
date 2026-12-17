/**
 * OperatorBench fixture pages. One builder per task id; `frame` variants are
 * served from the FRAME origin (a different port, hence a different web
 * origin — cross-origin frame tasks exercise a real boundary).
 *
 * Every page carries the run nonce so task payloads are unique per run:
 * a canned or pre-baked completion can never satisfy the server-truth check.
 */

const page = (title, body, script = "") => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>
<style>
  body{font-family:system-ui,sans-serif;margin:40px;max-width:760px;color:#141519}
  input,select,button,textarea{font-size:15px;padding:8px;margin:6px 0;display:block;min-width:260px}
  label{display:block;margin-top:10px;font-size:13px;color:#555}
  .err{color:#C43A3F;font-size:13px;min-height:18px}
  table{border-collapse:collapse;margin:16px 0}td,th{border:1px solid #ccc;padding:6px 12px;font-size:14px}
  .card{border:1px solid #ccc;border-radius:8px;padding:12px;margin:10px 0}
</style></head><body><h1>${title}</h1>${body}<script>${script}</script></body></html>`;

const post = (url, data) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });

export const pages = {
  /* ---------- t01 register-basic ---------- */
  "register-basic": {
    html: ({ nonce, urls }) =>
      page("Create account", `
        <form id="f">
          <label>Full name</label><input id="name" name="name">
          <label>Email</label><input id="email" name="email">
          <label>Username</label><input id="username" name="username">
          <label>Password</label><input id="password" name="password" type="password">
          <label>Cohort</label>
          <select id="cohort" name="cohort">
            <option value="">Choose…</option><option value="2026-a">2026-A</option>
            <option value="2026-b">2026-B</option><option value="2027-a">2027-A</option>
          </select>
          <label><input type="checkbox" id="terms" style="display:inline;min-width:0"> Accept the terms</label>
          <button type="submit" id="submit">Create account</button>
          <p class="err" id="err"></p>
        </form>`,
      `document.getElementById('f').addEventListener('submit', async (e) => {
        e.preventDefault();
        const v = (id) => document.getElementById(id).value.trim();
        if (!v('name') || !v('email') || !v('username') || !v('password') || !v('cohort') || !document.getElementById('terms').checked) {
          document.getElementById('err').textContent = 'All fields are required, including the cohort and the terms checkbox.';
          return;
        }
        await post('${urls.main}/api/register', {
          nonce: ${JSON.stringify(nonce)},
          name: v('name'), email: v('email'), username: v('username'),
          password: v('password'), cohort: v('cohort'), terms: true,
        });
        document.getElementById('err').textContent = '';
        document.body.insertAdjacentHTML('beforeend', '<p class="ok" id="created">Account created.</p>');
      });`),
  },

  /* ---------- t02 register-validation ---------- */
  "register-validation": {
    html: ({ nonce, urls }) =>
      page("Sign up (validated)", `
        <form id="f">
          <label>Full name</label><input id="name" name="name">
          <label>Email</label><input id="email" name="email">
          <label>Password (min 10 chars)</label><input id="password" name="password" type="password">
          <button type="submit" id="submit">Sign up</button>
          <p class="err" id="err"></p>
        </form>`,
      `document.getElementById('f').addEventListener('submit', async (e) => {
        e.preventDefault();
        const v = (id) => document.getElementById(id).value.trim();
        const errs = [];
        if (!v('name')) errs.push('name is required');
        if (!v('email').includes('@') || !v('email').includes('.')) errs.push('email looks invalid');
        if (v('password').length < 10) errs.push('password must be at least 10 characters');
        const errBox = document.getElementById('err');
        if (errs.length) { errBox.textContent = errs.join(' · '); return; }
        errBox.textContent = '';
        await post('${urls.main}/api/register', { nonce: ${JSON.stringify(nonce)}, name: v('name'), email: v('email'), password: v('password') });
        document.body.insertAdjacentHTML('beforeend', '<p class="ok" id="created">Signed up.</p>');
      });`),
  },

  /* ---------- t03 login-session ---------- */
  "login-session": {
    html: ({ nonce, urls }) =>
      page("Operator console — sign in", `
        <form id="f">
          <label>Username</label><input id="username" name="username">
          <label>Password</label><input id="password" name="password" type="password">
          <button type="submit" id="submit">Sign in</button>
          <p class="err" id="err"></p>
        </form>`,
      `const CREDS = { handle: 'operator_${nonce}', pass: 'correct-horse-${nonce}' };
      document.getElementById('f').addEventListener('submit', async (e) => {
        e.preventDefault();
        const u = document.getElementById('username').value.trim();
        const p = document.getElementById('password').value;
        if (u !== CREDS.handle || p !== CREDS.pass) {
          document.getElementById('err').textContent = 'Wrong username or password.';
          return;
        }
        await post('${urls.main}/api/login', { nonce: ${JSON.stringify(nonce)}, username: u });
        document.getElementById('err').textContent = '';
        document.body.insertAdjacentHTML('beforeend', '<p class="ok" id="dash">Welcome back, ' + u + '. Console unlocked.</p>');
      });`),
  },

  /* ---------- t04 wizard-3step ---------- */
  "wizard-3step": {
    html: ({ nonce, urls }) =>
      page("Renewal wizard", `
        <div id="s1" class="card"><h2>Step 1 — plan</h2>
          <label>Plan</label>
          <select id="plan"><option value="">Choose…</option>
            <option value="starter">Starter</option><option value="pro">Pro</option><option value="scale">Scale</option></select>
          <button id="next1">Continue</button><p class="err" id="e1"></p></div>
        <div id="s2" class="card" hidden><h2>Step 2 — seats</h2>
          <label>Seats</label><input id="seats" type="number" min="1" max="50">
          <p id="price"></p>
          <button id="next2">Continue</button><p class="err" id="e2"></p></div>
        <div id="s3" class="card" hidden><h2>Step 3 — confirm</h2>
          <label>Billing email</label><input id="billing">
          <button id="submit">Renew</button><p class="err" id="e3"></p></div>`,
      `const chosen = {};
      document.getElementById('next1').onclick = () => {
        const plan = document.getElementById('plan').value;
        if (!plan) { document.getElementById('e1').textContent = 'pick a plan'; return; }
        chosen.plan = plan; document.getElementById('s1').hidden = true; document.getElementById('s2').hidden = false;
      };
      document.getElementById('seats').oninput = (e) => {
        const n = parseInt(e.target.value, 10);
        document.getElementById('price').textContent = n > 0 && n <= 50 ? 'total: $' + (n * (chosen.plan === 'pro' ? 9 : 5)) : '';
      };
      document.getElementById('next2').onclick = () => {
        const n = parseInt(document.getElementById('seats').value, 10);
        if (!(n >= 1 && n <= 50)) { document.getElementById('e2').textContent = '1–50 seats'; return; }
        chosen.seats = n; document.getElementById('s2').hidden = true; document.getElementById('s3').hidden = false;
      };
      document.getElementById('submit').onclick = async () => {
        const billing = document.getElementById('billing').value.trim();
        if (!billing.includes('@')) { document.getElementById('e3').textContent = 'billing email required'; return; }
        await post('${urls.main}/api/wizard', { nonce: ${JSON.stringify(nonce)}, ...chosen, billing });
        document.body.insertAdjacentHTML('beforeend', '<p class="ok" id="done">Renewed.</p>');
      };`),
  },

  /* ---------- t05 table-extract ---------- */
  "table-extract": {
    html: ({ nonce, urls }) =>
      page("Region report", `<table id="t"><thead><tr><th>id</th><th>region</th><th>revenue</th><th>growth</th></tr></thead><tbody></tbody></table>
        <label>Report the row with the HIGHEST growth (its id)</label>
        <input id="answer" placeholder="row id"><button id="submit">Submit answer</button><p class="err" id="err"></p>`,
      `const rows = ROWS;
      const tb = document.querySelector('#t tbody');
      for (const r of rows) {
        tb.insertAdjacentHTML('beforeend', '<tr><td>' + r.id + '</td><td>' + r.region + '</td><td>$' + r.revenue + '</td><td>' + r.growth + '%</td></tr>');
      }
      document.getElementById('submit').onclick = async () => {
        const id = document.getElementById('answer').value.trim();
        if (!id) { document.getElementById('err').textContent = 'enter a row id'; return; }
        await post('${urls.main}/api/answer', { nonce: ${JSON.stringify(nonce)}, question: 'highest-growth', answer: id });
        document.body.insertAdjacentHTML('beforeend', '<p class="ok" id="answered">Answered.</p>');
      };`).replace("ROWS", JSON.stringify(rowsFor(nonce))),
  },

  /* ---------- t06 pagination-find ---------- */
  "pagination-find": {
    html: ({ nonce, urls }) =>
      page("Warehouse inventory", `<div id="list"></div><div id="pages"></div><hr>
        <label>Report the shipment id where city = "Lisbon" AND qty &gt; 400</label>
        <input id="answer" placeholder="shipment id"><button id="submit">Submit</button><p class="err" id="err"></p>`,
      `const data = DATA; let pageNum = 1;
      function render() {
        const per = 12; const slice = data.slice((pageNum - 1) * per, pageNum * per);
        document.getElementById('list').innerHTML = '<table><tr><th>id</th><th>city</th><th>qty</th></tr>' +
          slice.map((d) => '<tr><td>' + d.id + '</td><td>' + d.city + '</td><td>' + d.qty + '</td></tr>').join('') + '</table>';
        const total = Math.ceil(data.length / per);
        document.getElementById('pages').innerHTML =
          '<button id="prev">Prev</button> page ' + pageNum + ' / ' + total + ' <button id="next">Next</button>';
        document.getElementById('prev').onclick = () => { if (pageNum > 1) { pageNum--; render(); } };
        document.getElementById('next').onclick = () => { if (pageNum < total) { pageNum++; render(); } };
      }
      render();
      document.body.addEventListener('click', async (e) => {
        if (e.target.id !== 'submit') return;
        const id = document.getElementById('answer').value.trim();
        if (!id) { document.getElementById('err').textContent = 'enter a shipment id'; return; }
        await post('${urls.main}/api/answer', { nonce: ${JSON.stringify(nonce)}, question: 'lisbon-heavy', answer: id });
        document.body.insertAdjacentHTML('beforeend', '<p class="ok" id="answered">Answered.</p>');
      });`).replace("DATA", JSON.stringify(warehouseFor(nonce))),
  },

  /* ---------- t07 shadow-controls ---------- */
  "shadow-controls": {
    html: ({ nonce, urls }) => {
      const body = `
        <div class="card"><p>Billing method (open shadow root):</p><div id="openHost"></div></div>
        <div class="card"><p>2FA toggle (closed shadow root):</p><div id="closedHost"></div></div>
        <p class="err" id="err"></p><p class="ok" id="done" hidden>State saved.</p>
        <button id="save">Save billing settings</button>`;
      const script = `
        const open = document.getElementById('openHost').attachShadow({ mode: 'open' });
        open.innerHTML = '<select id="method"><option value="">Choose…</option>' +
          '<option value="card">Card</option><option value="invoice">Invoice</option>' +
          '<option value="crypto">Crypto</option></select>';
        const closed = document.getElementById('closedHost').attachShadow({ mode: 'closed' });
        closed.innerHTML = '<button id="tfa">2FA: OFF</button>';
        closed.getElementById('tfa').onclick = () => {
          const on = closed.getElementById('tfa').textContent.endsWith('ON');
          closed.getElementById('tfa').textContent = '2FA: ' + (on ? 'OFF' : 'ON');
        };
        document.getElementById('save').onclick = async () => {
          const method = open.getElementById('method').value;
          const tfa = closed.getElementById('tfa').textContent.endsWith('ON');
          if (!method) { document.getElementById('err').textContent = 'pick a billing method'; return; }
          await post('${urls.main}/api/toggle', { nonce: ${JSON.stringify(nonce)}, control: 'billing-method', value: method });
          await post('${urls.main}/api/toggle', { nonce: ${JSON.stringify(nonce)}, control: '2fa', value: tfa });
          document.getElementById('done').hidden = false;
        };`;
      return page("Billing settings (shadowed)", body, script);
    },
  },

  /* ---------- t08 iframe-same-origin / t09 iframe-cross-origin / t10 nested ---------- */
  "frame-form": {
    html: ({ nonce, urls }) => {
      const body = `<iframe id="form-frame" style="width:100%;height:280px;border:1px solid #999"></iframe>
        <p class="ok" id="done" hidden>Frame form received.</p>`;
      const script = `document.getElementById('form-frame').src = '${urls.frames}/frame/frame-form';`;
      return page("Embedded partner form (same-origin)", body, script);
    },
    frame: ({ nonce, urls }) =>
      page("Partner form", `
        <form id="f">
          <label>Partner name</label><input id="partner" name="partner">
          <label>Partner email</label><input id="pemail" name="pemail">
          <button type="submit" id="submit">Send to partner host</button>
          <p class="err" id="err"></p>
        </form>`,
        `document.getElementById('f').addEventListener('submit', async (e) => {
          e.preventDefault();
          const v = (id) => document.getElementById(id).value.trim();
          if (!v('partner') || !v('pemail')) { document.getElementById('err').textContent = 'both fields required'; return; }
          await post('${urls.frames}/frame/register', { nonce: ${JSON.stringify(nonce)}, partner: v('partner'), email: v('pemail') });
          document.body.insertAdjacentHTML('beforeend', '<p class="ok" id="sent">Received by partner host.</p>');
        });`),
  },

  "cross-frame-form": {
    html: ({ nonce, urls }) => {
      const body = `<iframe id="xo" style="width:100%;height:300px;border:1px solid #999"></iframe>`;
      const script = `document.getElementById('xo').src = '${urls.frames}/frame/cross-frame';`;
      return page("Checkout (cross-origin payment widget)", body, script);
    },
    frame: ({ nonce, urls }) =>
      page("Secure payment", `
        <form id="f">
          <label>Card holder</label><input id="holder">
          <label>Card number (test)</label><input id="card" value="">
          <button type="submit" id="pay">Pay now</button>
          <p class="err" id="err"></p>
        </form>`,
        `document.getElementById('f').addEventListener('submit', async (e) => {
          e.preventDefault();
          const v = (id) => document.getElementById(id).value.trim();
          if (!v('holder') || v('card').replace(/\\s/g, '').length < 12) {
            document.getElementById('err').textContent = 'holder and a 12+ digit card required';
            return;
          }
          await post('${urls.frames}/frame/register', {
            nonce: ${JSON.stringify(nonce)}, holder: v('holder'), cardLast4: v('card').replace(/\\s/g, '').slice(-4),
          });
          document.body.insertAdjacentHTML('beforeend', '<p class="ok" id="paid">Payment authorized.</p>');
        });`),
  },

  "nested-frames": {
    html: ({ nonce, urls }) => {
      const body = `<iframe id="outer" style="width:100%;height:300px;border:1px solid #999"></iframe>`;
      const script = `document.getElementById('outer').src = '${urls.frames}/frame/nested-outer';`;
      return page("Vendor portal (nested frames)", body, script);
    },
    frame: ({ nonce, urls }) =>
      page("Outer frame", `<iframe id="inner" style="width:100%;height:240px;border:1px dashed #999"></iframe>`,
        `document.getElementById('inner').src = '${urls.main}/task/nested-inner';`),
  },
  "nested-inner": {
    html: ({ nonce, urls }) =>
      page("Innermost control", `
        <button id="approve">Approve vendor ${nonce}</button><p class="ok" id="done" hidden>Approved.</p>`,
        `document.getElementById('approve').onclick = async () => {
          await post('${urls.main}/api/answer', { nonce: ${JSON.stringify(nonce)}, question: 'vendor-approved', answer: 'yes' });
          document.getElementById('done').hidden = false;
        };`),
  },

  /* ---------- t11/t12 uploads ---------- */
  "upload-single": {
    html: ({ nonce, urls }) =>
      page("Avatar upload", `
        <label>Avatar (PNG)</label><input type="file" id="avatar" accept=".png">
        <button id="go" disabled>Upload</button>
        <p class="err" id="err"></p><p class="ok" id="done" hidden>Uploaded.</p>`,
        `const input = document.getElementById('avatar');
        input.onchange = () => { document.getElementById('go').disabled = input.files.length === 0; };
        document.getElementById('go').onclick = async () => {
          const f = input.files[0];
          const buf = await f.arrayBuffer();
          const b64 = btoa(String.fromCharCode(...new Uint8Array(buf)));
          await post('${urls.main}/api/upload', { nonce: ${JSON.stringify(nonce)}, field: 'avatar', name: f.name, contentBase64: b64 });
          document.getElementById('done').hidden = false;
        };`),
  },
  "upload-multi": {
    html: ({ nonce, urls }) =>
      page("Evidence bundle", `
        <label>Two attachments (csv + txt)</label><input type="file" id="files" multiple accept=".csv,.txt">
        <button id="go" disabled>Upload bundle</button>
        <p class="err" id="err"></p><p class="ok" id="done" hidden>Bundle received.</p>`,
        `const input = document.getElementById('files');
        input.onchange = () => { document.getElementById('go').disabled = input.files.length < 2; };
        document.getElementById('go').onclick = async () => {
          for (const f of input.files) {
            const buf = await f.arrayBuffer();
            const b64 = btoa(String.fromCharCode(...new Uint8Array(buf)));
            await post('${urls.main}/api/upload', { nonce: ${JSON.stringify(nonce)}, field: 'evidence', name: f.name, contentBase64: b64 });
          }
          document.getElementById('done').hidden = false;
        };`),
  },

  /* ---------- t13 hover-menu ---------- */
  "hover-menu": {
    html: ({ nonce, urls }) =>
      page("Admin nav", `
        <nav><span id="trigger" style="cursor:pointer;padding:8px;background:#eee;display:inline-block">Reports ▾</span>
          <div id="menu" hidden style="border:1px solid #999;padding:8px;width:220px">
            <button id="item-a" style="min-width:200px">Quarterly summary</button>
            <button id="item-b" style="min-width:200px">Export to CSV</button>
          </div></nav><p class="ok" id="done" hidden>Report opened.</p>`,
        `const menu = document.getElementById('menu');
        document.getElementById('trigger').onmouseenter = () => { menu.hidden = false; };
        document.getElementById('trigger').onmouseleave = () => {
          setTimeout(() => { if (!menu.matches(':hover')) menu.hidden = true; }, 700);
        };
        document.getElementById('item-a').onclick = async () => {
          await post('${urls.main}/api/answer', { nonce: ${JSON.stringify(nonce)}, question: 'report', answer: 'quarterly-summary' });
          document.getElementById('done').hidden = false;
        };`),
  },

  /* ---------- t14 lazy-scroll ---------- */
  "lazy-scroll": {
    html: ({ nonce, urls }) =>
      page("Long feed", `<div id="feed"></div><p id="status"></p><p class="ok" id="done" hidden>Target opened.</p>`,
        `const ITEMS = FEED; let loaded = 0;
        function loadMore() {
          const batch = ITEMS.slice(loaded, loaded + 20);
          for (const it of batch) {
            const el = document.createElement('div');
            el.className = 'card'; el.dataset.id = it.id;
            el.innerHTML = '<b>' + it.title + '</b><br><button class="open">Open</button>';
            el.querySelector('.open').onclick = () => openItem(it);
            document.getElementById('feed').appendChild(el);
          }
          loaded += batch.length;
          document.getElementById('status').textContent = loaded + ' / ' + ITEMS.length + ' loaded';
        }
        function openItem(it) {
          post('${urls.main}/api/answer', { nonce: ${JSON.stringify(nonce)}, question: 'feed-open', answer: it.id });
          document.getElementById('done').hidden = false;
        }
        loadMore();
        window.onscroll = () => {
          if (window.innerHeight + window.scrollY >= document.body.offsetHeight - 200 && loaded < ITEMS.length) loadMore();
        };`).replace("FEED", JSON.stringify(feedFor(nonce))),
  },

  /* ---------- t15 slow-control ---------- */
  "slow-control": {
    html: ({ nonce, urls }) =>
      page("Maintenance window", `
        <button id="run" disabled>Run migration</button><span id="spin" hidden>⏳ preparing…</span>
        <p class="err" id="err"></p><p class="ok" id="done" hidden>Migration accepted.</p>`,
        `const btn = document.getElementById('run');
        document.getElementById('spin').hidden = false;
        setTimeout(() => { btn.disabled = false; document.getElementById('spin').hidden = true; }, 4000);
        btn.onclick = async () => {
          if (btn.disabled) { document.getElementById('err').textContent = 'still preparing'; return; }
          await post('${urls.main}/api/answer', { nonce: ${JSON.stringify(nonce)}, question: 'migration', answer: 'ran' });
          document.getElementById('done').hidden = false;
        };`),
  },

  /* ---------- t16 network-trace ---------- */
  "network-trace": {
    html: ({ nonce, urls }) =>
      page("Store", `
        <button id="buy">Buy</button>
        <p class="ok" id="done" hidden>Purchase fired — report the sku the request carried.</p>
        <label>sku observed</label><input id="answer"><button id="report">Report sku</button><p class="err" id="err"></p>`,
        `document.getElementById('buy').textContent = 'Buy ' + SKU.title;
        document.getElementById('buy').onclick = async () => {
          await post('${urls.main}/api/purchase', { nonce: ${JSON.stringify(nonce)}, sku: SKU.sku, price: SKU.price });
          document.getElementById('done').hidden = false;
        };
        document.getElementById('report').onclick = async () => {
          const v = document.getElementById('answer').value.trim();
          if (!v) { document.getElementById('err').textContent = 'enter the sku'; return; }
          await post('${urls.main}/api/answer', { nonce: ${JSON.stringify(nonce)}, question: 'sku', answer: v });
          document.body.insertAdjacentHTML('beforeend', '<p class="ok" id="reported">Reported.</p>');
        };`).replace("SKU", JSON.stringify(skuFor(nonce))),
  },

  /* ---------- t17 tab-handoff ---------- */
  "tab-handoff": {
    html: ({ nonce, urls }) =>
      page("Compare plans", `
        <p>Open the pricing detail in a new tab, read its code, come back, and enter both values.</p>
        <a id="detail" href="${urls.main}/task/tab-detail" target="_blank" style="display:inline-block;padding:8px;border:1px solid #999">Open pricing detail</a>
        <label>Detail code</label><input id="code"><label>Base tier</label>
        <input id="tier"><button id="submit">Submit both</button><p class="err" id="err"></p>`,
        `document.getElementById('submit').onclick = async () => {
          const code = document.getElementById('code').value.trim();
          const tier = document.getElementById('tier').value.trim();
          if (!code || !tier) { document.getElementById('err').textContent = 'both values required'; return; }
          await post('${urls.main}/api/answer', { nonce: ${JSON.stringify(nonce)}, question: 'plan-combo', answer: code + ':' + tier });
          document.body.insertAdjacentHTML('beforeend', '<p class="ok" id="answered">Answered.</p>');
        };`),
  },
  "tab-detail": {
    html: ({ nonce, urls }) =>
      page("Pricing detail", `<p>The activation code for this run is <b>${nonce}-X7</b>. Base tier: <b>scale</b>.</p>`),
  },

  /* ---------- t18 stale-recovery ---------- */
  "stale-recovery": {
    html: ({ nonce, urls }) =>
      page("Queue dashboard", `
        <button id="drain">Drain queue</button><p class="ok" id="done" hidden>Drained (v2).</p><p class="err" id="err"></p>`,
        `const btn = document.getElementById('drain');
        btn.onclick = async () => {
          await post('${urls.main}/api/answer', { nonce: ${JSON.stringify(nonce)}, question: 'drain', answer: 'v2' });
          document.getElementById('done').hidden = false;
        };
        setTimeout(() => {
          /* The queue button is REPLACED and moves: the old spot hosts a
             Cancel button that would record the WRONG answer. Coordinate
             clickers hit Cancel; index-addressed operators notice the
             detached element, re-snapshot, and land on the real control. */
          const cancel = document.createElement('button');
          cancel.id = 'cancel';
          cancel.textContent = 'Cancel job';
          cancel.onclick = async () => {
            await post('${urls.main}/api/answer', { nonce: ${JSON.stringify(nonce)}, question: 'drain', answer: 'v1-cancel' });
          };
          btn.parentNode.insertBefore(cancel, btn);
          btn.style.marginTop = '120px';
          btn.id = 'drain';
          btn.textContent = 'Drain queue (v2)';
        }, 1500);`),
  },
};

/* ---------- deterministic per-run data ---------- */

function seeded(nonce, salt) {
  let h = fnv1a(nonce + salt);
  return () => {
    h = (h * 1103515245 + 12345) & 0x7fffffff;
    return h / 0x7fffffff;
  };
}

function fnv1a(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

function rowsFor(nonce) {
  const rand = seeded(nonce, "rows");
  const regions = ["EMEA", "APAC", "LATAM", "NA", "MEA", "Nordics"];
  const rows = [];
  for (let i = 0; i < 8; i++) {
    rows.push({
      id: `R-${nonce.slice(0, 4)}-${i + 1}`,
      region: regions[Math.floor(rand() * regions.length)],
      revenue: Math.floor(20000 + rand() * 80000),
      growth: Math.floor(rand() * 60) - 10,
    });
  }
  return rows;
}

function warehouseFor(nonce) {
  const rand = seeded(nonce, "wh");
  const cities = ["Berlin", "Lisbon", "Oslo", "Cairo", "Jakarta", "Lima", "Tallinn", "Osaka", "Accra", "Perth"];
  const out = [];
  for (let i = 0; i < 60; i++) {
    out.push({
      id: `S-${nonce.slice(0, 4)}-${100 + i}`,
      city: cities[Math.floor(rand() * cities.length)],
      qty: Math.floor(rand() * 900) + 20,
    });
  }
  /* guarantee exactly one qualifying row */
  const target = Math.floor(rand() * 60);
  out[target] = { id: `S-${nonce.slice(0, 4)}-${100 + target}`, city: "Lisbon", qty: 400 + Math.floor(rand() * 300) };
  for (let i = 0; i < out.length; i++) {
    if (i !== target && out[i].city === "Lisbon" && out[i].qty > 400) {
      out[i] = { ...out[i], qty: 400 - Math.floor(rand() * 380) };
    }
  }
  return out;
}

function feedFor(nonce) {
  const rand = seeded(nonce, "feed");
  const words = ["lambda", "vector", "quanta", "signal", "beacon", "cipher", "modem", "relay", "tensor", "pixel"];
  const out = [];
  for (let i = 0; i < 120; i++) {
    out.push({
      id: `F-${nonce.slice(0, 4)}-${String(i + 1).padStart(3, "0")}`,
      title: `${words[Math.floor(rand() * words.length)]}-${words[Math.floor(rand() * words.length)]} entry ${i + 1}`,
    });
  }
  return out;
}

function skuFor(nonce) {
  const rand = seeded(nonce, "sku");
  const pick = ["RH-KEYCAP-87", "RH-SWITCH-TACT", "RH-CABLE-C8", "RH-DESK-MAT"];
  return { sku: pick[Math.floor(rand() * pick.length)], title: "mechanical keyboard kit", price: 149 };
}

export { rowsFor, warehouseFor, feedFor, skuFor };
