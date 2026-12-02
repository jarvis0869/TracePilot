import type { FaultCtx } from "./faults.js";

export interface PageCtx {
  run: string;
  faultParam: string;
  seed: number;
  f: FaultCtx;
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const CSS = `
*{box-sizing:border-box}body{margin:0;font:14px/1.45 system-ui,sans-serif;background:#16181c;color:#e6e6e6}
header{display:flex;gap:16px;align-items:center;padding:10px 20px;border-bottom:1px solid #2a2d33;background:#1b1e23}
header strong{margin-right:auto}a{color:#8ab4ff}main{max-width:880px;margin:24px auto;padding:0 20px}
section,form,[role=dialog]{border:1px solid #2a2d33;border-radius:6px;padding:14px;margin:14px 0;background:#1b1e23}
label{display:block;margin:8px 0 4px;color:#aab}input,select,textarea{background:#101215;color:#eee;border:1px solid #333;border-radius:4px;padding:6px 8px;min-width:260px}
button{background:#2b5bd7;color:#fff;border:0;border-radius:4px;padding:7px 12px;margin:8px 6px 0 0;cursor:pointer}
button.secondary{background:#30343b}.row{display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap}
table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #2a2d33;padding:6px;text-align:left}
[role=dialog]{position:fixed;top:80px;left:50%;transform:translateX(-50%);width:460px;box-shadow:0 10px 40px #000a}
[role=status]{min-height:20px;color:#9fd49f}.error{color:#f08a8a}`;

export function layout(c: PageCtx, title: string, body: string, script = ""): string {
  const q = `run=${encodeURIComponent(c.run)}&fault=${encodeURIComponent(c.faultParam)}&seed=${c.seed}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)} · Acme Deploy</title><style>${CSS}</style></head>
<body><header><strong>Acme Deploy</strong>
<nav aria-label="Primary"><a href="/search?${q}">Projects</a> · <a href="/records?${q}">Deployments</a> · <a href="/settings?${q}">Settings</a> · <a href="/deploy?${q}">${c.f.text("New deployment", "Deploy")}</a></nav></header>
<main>${body}</main>
<script>window.__TP={run:${JSON.stringify(c.run)},fault:${JSON.stringify(c.faultParam)},seed:${c.seed}};
async function post(path,body){const r=await fetch(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({run:__TP.run,...body})});if(!r.ok)throw new Error('HTTP '+r.status);return r.json();}
${script}</script></body></html>`;
}

const hidden = (c: PageCtx) =>
  `<input type="hidden" name="run" value="${esc(c.run)}"><input type="hidden" name="fault" value="${esc(c.faultParam)}"><input type="hidden" name="seed" value="${c.seed}">`;

// ---------------------------------------------------------------- search ---
export function searchPage(c: PageCtx): string {
  const { f } = c;
  const btnId = f.id("search-btn");
  const label = f.has("similar-decoy") ? "Go" : f.text("Search", "Find");
  const button = `<button id="${btnId}" type="submit">${label}</button>`;
  const delayed = f.has("delayed-render");
  const delayMs = Math.round(600 + f.rand() * 900);
  const parts = f.shuffle([
    `<div><label for="${f.id("search-input")}">Search projects</label><input id="${f.id("search-input")}" name="q" autocomplete="off"></div>`,
    delayed ? `<span id="btn-slot"></span><template id="btn-tpl">${button}</template>` : button,
  ]);
  const decoy = f.has("similar-decoy")
    ? `<section aria-labelledby="logs-h"><h2 id="logs-h">Build logs</h2><input aria-label="Filter logs"><button type="button" id="${f.id("search-logs-btn")}" class="secondary" onclick="post('/api/decoy',{name:'search-logs'})">Search logs</button></section>`
    : "";
  const dup = f.has("duplicate-buttons")
    ? `<button id="${f.id("search-btn-2")}" type="submit" name="scope" value="archived">${label}</button>`
    : "";
  // The seed decides whether the wrong twin comes first, so document order carries no signal.
  const twinFirst = f.has("duplicate-buttons") && f.rand() < 0.5;
  const script = [
    delayed ? `setTimeout(()=>{const t=document.getElementById('btn-tpl');document.getElementById('btn-slot').replaceWith(t.content.cloneNode(true));},${delayMs});` : "",
    f.has("component-replacement")
      ? `let replaced=false;document.querySelector('input[name=q]').addEventListener('input',()=>{if(replaced)return;replaced=true;setTimeout(()=>{const old=document.querySelector('#search-form button[type=submit]');const n=document.createElement('button');n.type='submit';n.id='search-'+Math.random().toString(36).slice(2,7);n.textContent=old.textContent;old.replaceWith(n);},120);});`
      : "",
  ].join("\n");
  return layout(
    c,
    "Projects",
    `<h1>Projects</h1>
<form id="search-form" role="search" aria-label="Project search" action="/results" method="get">${hidden(c)}
<div class="row">${twinFirst ? dup + parts.join("") : parts.join("") + dup}</div></form>${decoy}
<section aria-labelledby="recent-h"><h2 id="recent-h">Recent activity</h2><p>api-gateway deployed to production 2 hours ago.</p></section>`,
    script,
  );
}

export const PROJECTS = ["api-gateway", "billing-service", "billing-worker", "auth-service", "search-indexer", "web-dashboard"];

export function resultsPage(c: PageCtx, q: string, scope: string): string {
  const hits = PROJECTS.filter((p) => p.includes(q.toLowerCase().trim()));
  return layout(
    c,
    "Results",
    `<h1>Search results</h1><p id="results-summary" role="status">${hits.length} result${hits.length === 1 ? "" : "s"} for “${esc(q)}”${scope === "archived" ? " in archived projects" : ""}</p>
<ul aria-label="Matching projects">${hits.map((h) => `<li>${esc(h)}</li>`).join("")}</ul>`,
  );
}

export function interstitialPage(c: PageCtx, next: string): string {
  return layout(
    c,
    "What's new",
    `<h1>What's new in Acme Deploy</h1><p>We've redesigned search.</p><a href="${esc(next)}">Continue to results</a>`,
  );
}

// -------------------------------------------------------------- settings ---
export function settingsPage(c: PageCtx): string {
  const { f } = c;
  const saveLabel = f.has("similar-decoy") ? "Apply" : f.text("Save settings", "Save changes");
  const saveId = f.id("save-settings-btn");
  const saveBtn = `<button id="${saveId}" data-target="production" onclick="save(this)">${saveLabel}</button>`;
  const dupBtn = f.has("duplicate-buttons")
    ? `<button id="${f.id("save-settings-btn-2")}" data-target="staging" onclick="save(this)">${saveLabel}</button>`
    : "";
  const actions = f.shuffle([
    `<button id="${f.id("cancel-btn")}" class="secondary" onclick="closeDlg()">Cancel</button>`,
    f.has("duplicate-buttons") && f.rand() < 0.5 ? dupBtn + saveBtn : saveBtn + dupBtn,
  ]);
  const draftLabel = f.has("similar-decoy") ? "Save settings draft" : "Save draft";
  const notes = `<section aria-labelledby="notes-h"><h2 id="notes-h">Release notes</h2><textarea aria-label="Release notes draft" rows="3"></textarea><br><button id="${f.id("save-draft-btn")}" class="secondary" onclick="post('/api/decoy',{name:'save-draft'}).then(()=>{document.getElementById('draft-status').textContent='Draft saved'})">${draftLabel}</button><span id="draft-status" role="status"></span></section>`;
  const opener = `<section aria-labelledby="ws-h"><h2 id="ws-h">Workspace</h2><p>Name: <span id="ws-name">acme-prod</span></p><button id="${f.id("open-settings")}" onclick="openDlg()">${f.text("Open settings", "Configure workspace")}</button></section>`;
  const blocks = f.shuffle([opener, notes]);
  const delayMs = Math.round(600 + f.rand() * 900);
  return layout(
    c,
    "Settings",
    `<h1>Settings</h1>${blocks.join("")}
<div role="dialog" aria-modal="true" aria-labelledby="dlg-h" id="settings-dialog" hidden>
<h2 id="dlg-h">Workspace settings</h2>
<label for="${f.id("workspace-name")}">Workspace name</label><input id="${f.id("workspace-name")}" value="acme-prod">
<label><input type="checkbox" id="${f.id("notify")}"> Email notifications</label>
<div class="row" id="dlg-actions">${f.has("delayed-render") ? "" : actions.join("")}</div>
<p role="status" id="settings-status"></p></div>`,
    `function openDlg(){document.getElementById('settings-dialog').hidden=false;${
      f.has("delayed-render")
        ? `setTimeout(()=>{document.getElementById('dlg-actions').innerHTML=${JSON.stringify(actions.join(""))};},${delayMs});`
        : ""
    }}
function closeDlg(){document.getElementById('settings-dialog').hidden=true;}
async function save(btn){const st=document.getElementById('settings-status');st.className='';st.textContent='Saving…';
const name=document.querySelector('#settings-dialog input:not([type=checkbox])').value;
try{await post('/api/settings',{workspaceName:name,target:btn.dataset.target,notify:String(document.querySelector('#settings-dialog input[type=checkbox]').checked)});st.textContent='Settings saved';document.getElementById('ws-name').textContent=name;}
catch(e){st.className='error';st.textContent='Could not save settings: '+e.message;}}`,
  );
}

// ---------------------------------------------------------------- deploy ---
export function deployPage(c: PageCtx): string {
  const { f } = c;
  const createLabel = f.text("Create deployment", "Deploy now");
  return layout(
    c,
    "New deployment",
    `<h1>New deployment</h1>
<form id="deploy-form" aria-label="New deployment" onsubmit="return false">
<fieldset id="step-1" style="border:0;padding:0"><legend>Step 1 of 2 · Target</legend>
<label for="${f.id("service-select")}">Service</label><select id="${f.id("service-select")}" name="service"><option value="">Choose…</option>${PROJECTS.map((p) => `<option>${p}</option>`).join("")}</select>
<label for="${f.id("env-select")}">Environment</label><select id="${f.id("env-select")}" name="env"><option>staging</option><option>production</option></select><br>
<button id="${f.id("next-btn")}" type="button" onclick="next()">Next</button></fieldset>
<fieldset id="step-2" hidden style="border:0;padding:0"><legend>Step 2 of 2 · Confirm</legend><p id="summary"></p>
<button id="${f.id("back-btn")}" type="button" class="secondary" onclick="back()">Back</button><button id="${f.id("create-btn")}" type="button" onclick="create()">${createLabel}</button></fieldset>
</form><p role="status" id="deploy-status"></p>`,
    `function next(){const s=document.querySelector('[name=service]').value;if(!s){document.getElementById('deploy-status').textContent='Choose a service';return;}
document.getElementById('summary').textContent='Deploy '+s+' to '+document.querySelector('[name=env]').value;document.getElementById('step-1').hidden=true;document.getElementById('step-2').hidden=false;}
function back(){document.getElementById('step-1').hidden=false;document.getElementById('step-2').hidden=true;}
async function create(){const st=document.getElementById('deploy-status');st.className='';st.textContent='Creating…';
try{const r=await post('/api/deployments',{service:document.querySelector('[name=service]').value,env:document.querySelector('[name=env]').value});st.textContent='Deployment '+r.id+' created';}
catch(e){st.className='error';st.textContent='Deployment failed: '+e.message;}}`,
  );
}

// --------------------------------------------------------------- records ---
export function recordsPage(c: PageCtx, rows: { id: string; service: string; env: string; status: string }[], status: string): string {
  const { f } = c;
  const delayed = f.has("delayed-render");
  const btn = `<button id="${f.id("apply-filter")}" type="submit">${f.text("Apply filter", "Filter")}</button>`;
  const parts = f.shuffle([
    `<div><label for="${f.id("status-filter")}">Status</label><select id="${f.id("status-filter")}" name="status"><option value="">All</option>${["succeeded", "failed", "running"].map((s) => `<option${s === status ? " selected" : ""}>${s}</option>`).join("")}</select></div>`,
    delayed ? `<span id="btn-slot"></span><template id="btn-tpl">${btn}</template>` : btn,
  ]);
  const shown = status ? rows.filter((r) => r.status === status) : rows;
  return layout(
    c,
    "Deployments",
    `<h1>Deployments</h1><form role="search" aria-label="Filter deployments" action="/records" method="get">${hidden(c)}<div class="row">${parts.join("")}</div></form>
<table aria-label="Deployments"><thead><tr><th>ID</th><th>Service</th><th>Env</th><th>Status</th></tr></thead><tbody>${shown
      .map((r) => `<tr><td>${r.id}</td><td>${esc(r.service)}</td><td>${r.env}</td><td>${r.status}</td></tr>`)
      .join("")}</tbody></table><p id="row-count" role="status">${shown.length} ${status ? status + " " : ""}deployments</p>`,
    delayed ? `setTimeout(()=>{const t=document.getElementById('btn-tpl');document.getElementById('btn-slot').replaceWith(t.content.cloneNode(true));},${Math.round(600 + f.rand() * 900)});` : "",
  );
}
