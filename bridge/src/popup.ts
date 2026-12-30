/** redhand-bridge popup — paste the pairing token printed by `redhand serve`. */

const hostInput = document.getElementById("host") as HTMLInputElement;
const portInput = document.getElementById("port") as HTMLInputElement;
const tokenInput = document.getElementById("token") as HTMLInputElement;
const statusDiv = document.getElementById("status") as HTMLDivElement;
const saveBtn = document.getElementById("save") as HTMLButtonElement;

/** The background worker dials the hub every 3s until it accepts the token —
 *  say so here so a refused connection reads like "start redhand serve", not "broken". */
const RETRY_NOTE = "the extension retries the hub every 3s until redhand serve accepts it";

function setStatus(text: string): void {
  statusDiv.textContent = text;
}

async function checkUpdate(): Promise<void> {
  /* The hub announces its version in auth-ok; a mismatch means the server
     updated on disk — the stable folder already carries the new files, so
     the one human step left is the reload click. */
  const stored = await chrome.storage.local.get(["serverVersion"]);
  const server = typeof stored["serverVersion"] === "string" ? stored["serverVersion"] : "";
  if (server === "") { return; }
  const mine = chrome.runtime.getManifest().version;
  if (server === mine) { return; }
  const note = document.createElement("div");
  note.setAttribute("style", "margin:6px 0;padding:6px 8px;border:1px solid #d97706;background:#fef3c7;color:#7c2d12;border-radius:6px;font-size:12px");
  note.textContent = `redhand updated: server ${server}, extension ${mine} — the new files are already in the folder you loaded. Click below, then hit the reload icon on the redhand card.`;
  const openBtn = document.createElement("button");
  openBtn.textContent = "Open chrome://extensions";
  openBtn.setAttribute("style", "margin-top:4px;padding:4px 10px;border:0;border-radius:6px;background:#7c2d12;color:#fff;font-size:12px;cursor:pointer");
  openBtn.addEventListener("click", () => { void chrome.tabs.create({ url: "chrome://extensions/" }); });
  note.appendChild(document.createElement("br"));
  note.appendChild(openBtn);
  statusDiv.parentElement?.appendChild(note);
}

async function loadStored(): Promise<void> {
  const stored = await chrome.storage.local.get(["hubToken", "hubHost", "hubPort"]);
  const token = typeof stored["hubToken"] === "string" ? stored["hubToken"] : "";
  tokenInput.value = token;
  hostInput.value = typeof stored["hubHost"] === "string" ? stored["hubHost"] : "";
  portInput.value = typeof stored["hubPort"] === "number" ? String(stored["hubPort"]) : "";
  if (token !== "") {
    setStatus(`token saved — ${RETRY_NOTE}`);
  }
}

saveBtn.addEventListener("click", async () => {
  const token = tokenInput.value.trim();
  if (token === "") {
    setStatus(`paste the token printed by redhand serve first — ${RETRY_NOTE}`);
    return;
  }
  const host = hostInput.value.trim();
  const portNumber = Number(portInput.value.trim());
  const port = portInput.value.trim() !== "" && Number.isInteger(portNumber) && portNumber > 0 && portNumber < 65_536 ? portNumber : 9223;
  await chrome.storage.local.set(
    host === "" ? { hubToken: token, hubHost: "127.0.0.1", hubPort: port } : { hubToken: token, hubHost: host, hubPort: port },
  );
  setStatus(`saved — connecting now; ${RETRY_NOTE}`);
});

void loadStored();
void checkUpdate();
