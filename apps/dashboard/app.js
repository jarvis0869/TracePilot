// TracePilot dashboard. Every number shown here comes from /api/* (recorded traces or benchmark trials).
const $view = document.getElementById("view");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const api = async (p, o) => {
  const r = await fetch(p, o);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
};
const pct = (p) => (p === null || p === undefined ? "n/a" : `${(100 * p).toFixed(1)}%`);
const kn = (r) => `${r.k}/${r.n}`;
const ci = (r) => (r.p === null ? "" : `[${Math.round(100 * r.lo)}, ${Math.round(100 * r.hi)}]`);
const status = (s) => `<span class="status s-${esc(s)}">${esc(s)}</span>`;
const yesno = (b, good = true) => `<span class="status s-${b === good ? "good" : "critical"}">${b ? "yes" : "no"}</span>`;

// Colour follows the entity: fixed slots, never by rank.
const STRAT_COLOR = { "A-css": "var(--s3)", "B-strong": "var(--s2)", "D-tracepilot": "var(--s1)" };
const STRAT_LABEL = { "A-css": "A · CSS selectors", "B-strong": "B · role/label locators", "D-tracepilot": "D · TracePilot" };
const FEATURES = ["name", "role", "label", "container", "stable", "structure"];
const FEAT_COLOR = Object.fromEntries(FEATURES.map((f, i) => [f, `var(--s${i + 1})`]));
const legend = (items) => `<div class="legend">${items.map(([c, l]) => `<span><i style="background:${c}"></i>${esc(l)}</span>`).join("")}</div>`;

// ---------------------------------------------------------------- router ---
async function route() {
  const [tab, arg] = (location.hash.slice(1) || "overview").split("/");
  document.querySelectorAll("nav a").forEach((a) => a.classList.toggle("active", a.dataset.tab === (tab === "run" ? "demo" : tab)));
  $view.innerHTML = `<p class="muted">Loading…</p>`;
  try {
    if (tab === "demo") await renderDemo();
    else if (tab === "run") await renderRun(arg);
    else if (tab === "bench") await renderBench(arg);
    else if (tab === "external") await renderExternal(arg);
    else await renderOverview();
  } catch (e) {
    $view.innerHTML = `<div class="card"><span class="status s-critical">error</span> ${esc(e.message)}</div>`;
  }
}
window.addEventListener("hashchange", route);
api("/api/status").then((s) => (document.getElementById("provider").textContent = `provider: ${s.provider}`)).catch(() => {});
route();

// -------------------------------------------------------------- overview ---
function runsTable(runs) {
  if (!runs.length) return `<p class="muted">No recorded runs yet. Use Live demo, <code>pnpm demo</code> or <code>pnpm demo:steel</code>.</p>`;
  return `<table><thead><tr><th>Time</th><th>Task</th><th>Condition</th><th>Provider / session</th><th>Runtime outcome</th><th>Ground truth</th><th class="num">Recoveries</th><th class="num">ms</th></tr></thead><tbody>${runs
    .map(
      (r) => `<tr class="click" onclick="location.hash='run/${esc(r.id)}'"><td class="mono">${esc(r.createdAt.slice(5, 19).replace("T", " "))}</td><td>${esc(r.scenario.title)}</td><td class="mono">${esc(r.scenario.condition)}</td>
      <td class="mono">${esc(r.provider)}<br><span class="muted">${esc(r.sessionId)}</span></td><td>${status(r.outcome)}</td>
      <td>${r.verdict ? (r.verdict.incorrect ? `<span class="status s-critical">incorrect</span>` : r.verdict.duplicate ? `<span class="status s-critical">duplicate</span>` : r.verdict.correct ? `<span class="status s-good">effect happened</span>` : `<span class="status s-SKIPPED">no effect</span>`) : "n/a"}</td>
      <td class="num">${r.recoveries}</td><td class="num">${r.totalMs}</td></tr>`,
    )
    .join("")}</tbody></table>`;
}

async function renderOverview() {
  const [st, runs, bench] = await Promise.all([api("/api/status"), api("/api/runs"), api("/api/bench")]);
  const std = bench.standard;
  const steelRuns = runs.filter((r) => r.provider.startsWith("steel"));
  const stats = [
    [st.provider, "browser provider"],
    [runs.length, "recorded runs"],
    [steelRuns.length, "runs on Steel"],
    [Object.values(bench).reduce((s, p) => s + p.trials.length, 0), "benchmark trials on disk"],
  ];
  $view.innerHTML = `<h1>Overview</h1><p class="sub">Fixture site: <code>${esc(st.fixture)}</code>. All values come from recorded traces in <code>.tracepilot/runs</code> and benchmark trials in <code>results/</code>.</p>
  <div class="grid g4">${stats.map(([v, l]) => `<div class="card stat"><div class="v">${esc(v)}</div><div class="l">${esc(l)}</div></div>`).join("")}</div>
  ${std ? `<div class="card" style="margin-top:14px"><h2>Confirmed completion under injected faults · standard profile</h2><p class="sub">Strategy reported success and server-side ground truth agrees. Denominator: faulted trials per strategy. <a href="#bench/standard">Details</a></p>${completionChart(std.overall, false)}</div>` : ""}
  <div class="card" style="margin-top:14px"><h2>Recent runs</h2>${runsTable(runs.slice(0, 12))}</div>`;
}

// ------------------------------------------------------------------ demo ---
async function renderDemo() {
  const [sc, runs, st] = await Promise.all([api("/api/scenarios"), api("/api/runs"), api("/api/status")]);
  const opt = (v, l) => `<option value="${esc(v)}">${esc(l)}</option>`;
  $view.innerHTML = `<h1>Live failure-recovery demo</h1>
  <p class="sub">Each button starts a real browser session (${esc(st.provider)}), runs the task against the fault-injection site, and records the trace. Ground truth comes from the site's server and is never visible to the runtime.</p>
  <div class="card"><h2>Scenarios</h2><div class="row presets">${sc.presets
    .map((p) => `<button data-task="${esc(p.task)}" data-cond="${esc(p.condition)}">${esc(p.label)}<br><span class="muted mono">${esc(p.task)} · ${esc(p.condition)}</span></button>`)
    .join("")}</div>
  <h3>Custom</h3><div class="row"><select id="task">${sc.tasks.map((t) => opt(t.id, `${t.title} (${t.split})`)).join("")}</select>
  <select id="cond">${Object.entries(sc.conditions).map(([k, v]) => opt(k, `${k}${v ? ` (${v})` : ""}`)).join("")}</select>
  <select id="seed">${[7, 101, 202, 303].map((s) => opt(s, `seed ${s}`)).join("")}</select>
  <button class="primary" id="go">Run</button><span id="msg" class="muted"></span></div></div>
  <div class="card" style="margin-top:14px"><h2>Recorded runs</h2>${runsTable(runs)}</div>`;
  const run = async (task, condition, seed) => {
    document.querySelectorAll("button").forEach((b) => (b.disabled = true));
    document.getElementById("msg").textContent = `Running ${task} · ${condition} in a real browser…`;
    try {
      const { id } = await api("/api/demo", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ task, condition, seed }) });
      location.hash = `run/${id}`;
    } catch (e) {
      document.getElementById("msg").textContent = e.message;
      document.querySelectorAll("button").forEach((b) => (b.disabled = false));
    }
  };
  document.querySelectorAll(".presets button").forEach((b) => (b.onclick = () => run(b.dataset.task, b.dataset.cond)));
  document.getElementById("go").onclick = () => run(task.value, cond.value, Number(seed.value));
}

// ------------------------------------------------------------- inspector ---
async function renderRun(id) {
  const t = await api(`/api/runs/${encodeURIComponent(id)}`);
  const r = t.run;
  const v = t.groundTruth?.verdict;
  const acted = r.actions.filter((a) => a.outcome !== "SKIPPED");
  $view.innerHTML = `<p><a href="#demo">← runs</a></p><h1>${esc(t.scenario.title)}</h1>
  <p class="sub mono">${esc(t.id)} · condition ${esc(t.scenario.condition)} (${esc(t.scenario.faults || "no faults")}) · seed ${t.scenario.seed} · ${esc(t.createdAt)}</p>
  <div class="grid g2">
    <div class="claim card" style="padding:0"><div><h3 style="margin-top:0">Runtime reports</h3>${status(r.outcome)}<div class="kv" style="margin-top:8px"><dt>Total</dt><dd class="mono">${r.totalMs} ms</dd><dt>Recoveries</dt><dd class="mono">${r.recoveriesUsed}</dd><dt>Indeterminate</dt><dd>${yesno(acted.some((a) => a.indeterminate), false)}</dd></div></div>
      <div><h3 style="margin-top:0">Ground truth (evaluator only)</h3>${v ? `<div class="kv"><dt>Intended effect</dt><dd>${yesno(v.correct)}</dd><dt>Incorrect action</dt><dd>${yesno(v.incorrect, false)}</dd><dt>Duplicate</dt><dd>${yesno(v.duplicate, false)}</dd></div>` : "n/a"}</div></div>
    <div class="card"><h2>Browser session</h2><div class="kv"><dt>Provider</dt><dd class="mono">${esc(t.session.provider)}</dd><dt>Session ID</dt><dd class="mono">${esc(t.session.sessionId)}</dd><dt>Connect</dt><dd class="mono">${t.session.connectMs} ms</dd>
      <dt>Steel viewer</dt><dd>${t.session.viewerUrl ? `<a href="${esc(t.session.viewerUrl)}" target="_blank" rel="noopener">open session viewer</a>` : `<span class="muted">not a Steel session</span>`}</dd><dt>Final URL</dt><dd class="mono">${esc(r.finalUrl)}</dd></div></div>
  </div>
  <div class="card" style="margin-top:14px"><h2>Action timeline</h2>${timeline(r)}${r.actions.map(actionDetail).join("")}</div>
  ${t.screenshot ? `<div class="card" style="margin-top:14px"><h2>Final page state</h2><img class="shot" alt="Browser screenshot at the end of the run" src="/api/runs/${encodeURIComponent(t.id)}/screenshot"></div>` : ""}`;
}

/** Gantt-style bar per action: time spent resolving, executing, verifying, recovering. */
function timeline(r) {
  const acts = r.actions.filter((a) => a.outcome !== "SKIPPED");
  const total = Math.max(1, acts.reduce((s, a) => s + a.timings.totalMs, 0));
  const W = 760, L = 130, rowH = 22, H = acts.length * rowH + 24;
  const x = (ms) => L + ((W - L - 70) * ms) / total;
  const PH = [["resolveMs", "resolve", "var(--s1)"], ["executeMs", "execute", "var(--s3)"], ["verifyMs", "verify", "var(--s4)"], ["recoveryMs", "recovery", "var(--s2)"]];
  let t0 = 0, out = "";
  acts.forEach((a, i) => {
    const y = 6 + i * rowH;
    out += `<text x="0" y="${y + 13}" class="ink">${esc(a.actionId)}</text>`;
    let cur = t0;
    for (const [k, label, c] of PH) {
      const w = x(cur + a.timings[k]) - x(cur);
      if (w > 0.5) out += `<rect x="${x(cur)}" y="${y + 3}" width="${Math.max(1, w - 2)}" height="12" rx="2" fill="${c}"><title>${esc(a.actionId)} ${label}: ${a.timings[k]} ms</title></rect>`;
      cur += a.timings[k];
    }
    out += `<text x="${x(t0 + a.timings.totalMs) + 6}" y="${y + 13}" class="mono">${a.timings.totalMs} ms</text>`;
    t0 += a.timings.totalMs;
  });
  out += `<line x1="${L}" x2="${W - 70}" y1="${H - 14}" y2="${H - 14}" stroke="var(--axis)"/><text x="${L}" y="${H - 2}">0</text><text x="${W - 70}" y="${H - 2}" text-anchor="end">${total} ms</text>`;
  return `${legend(PH.map(([, l, c]) => [c, l]))}<svg viewBox="0 0 ${W} ${H}" width="${W}" style="max-width:100%;height:auto" role="img" aria-label="Action timeline">${out}</svg>`;
}

function actionDetail(a) {
  const recs = a.recovery || [];
  const open = recs.length || a.outcome !== "SUCCEEDED" ? "open" : "";
  return `<details class="action" ${open}><summary>${status(a.outcome)}<b>${esc(a.actionId)}</b><span class="muted">${esc(a.type)} · ${esc(a.risk)} · ${esc(a.description)}</span>
    <span class="muted" style="margin-left:auto">executed ${a.executed ? "yes" : "no"} · verified ${a.verified ? "yes" : "no"}${a.indeterminate ? " · INDETERMINATE" : ""}</span></summary>
  ${a.reason ? `<p class="note">${esc(a.reason)}</p>` : ""}
  ${a.failures.length ? `<h3>Failure classification</h3><table><tbody>${a.failures.map((f) => `<tr><td class="mono">${esc(f.cls)}</td><td class="mono">${esc(f.dispatch)}</td><td>${esc(f.message)}</td></tr>`).join("")}</tbody></table>` : ""}
  ${recs.map(recoveryDetail).join("")}
  ${a.postconditions.length ? `<h3>Postconditions</h3><table><tbody>${a.postconditions.map((c) => `<tr><td>${yesno(c.ok)}</td><td>${esc(c.condition.description || c.condition.kind)}</td><td class="mono muted">${esc(c.observed)}</td><td class="num">${c.ms} ms</td></tr>`).join("")}</tbody></table>` : ""}
  <h3>State transitions</h3><table><tbody>${a.transitions.map((t) => `<tr><td class="num">${t.atMs} ms</td><td class="mono">${esc(t.from)} → <b>${esc(t.to)}</b></td><td class="muted">${esc(t.reason || "")}</td></tr>`).join("")}</tbody></table></details>`;
}

function recoveryDetail(rec) {
  const p = rec.policy;
  const pol = `<h3>Safety decision · attempt ${rec.attempt}</h3><div class="kv"><dt>Strategy</dt><dd class="mono">${esc(rec.strategy)}</dd><dt>Policy</dt><dd>${p.allow ? `<span class="status s-good">allowed</span>` : `<span class="status s-warning">${esc(p.outcome)}</span>`} ${esc(p.reason)}</dd><dt>Result</dt><dd class="mono">${esc(rec.result)}</dd></div>`;
  const rk = rec.ranking;
  if (!rk) return pol;
  return `${pol}<h3>Candidate ranking</h3><p class="muted" style="margin:0 0 4px">${rk.considered} elements captured (${rk.visitedNodes} nodes visited${rk.truncated ? ", truncated" : ""}); ${rk.rejected.length} rejected by hard constraints; decision <b>${esc(rk.decision)}</b>${rk.abstainReason ? ` (${esc(rk.abstainReason)})` : ""}; margin ${rk.margin ?? "n/a"} (min ${rk.minMargin}). Scores are heuristics, not probabilities.</p>
  ${rankingChart(rk, rec.chosen)}
  ${rk.rejected.length ? `<details><summary class="muted" style="cursor:pointer">Rejected candidates (${rk.rejected.length})</summary><table><tbody>${rk.rejected.map((x) => `<tr><td class="mono">${esc(x.summary)}</td><td class="muted">${esc(x.reason)}</td></tr>`).join("")}</tbody></table></details>` : ""}`;
}

/** Stacked per-feature contributions; the bar length is the total score. */
function rankingChart(rk, chosen) {
  const rows = rk.top;
  if (!rows.length) return `<p class="muted">No admissible candidates.</p>`;
  const W = 760, L = 300, R = 70, rowH = 24, H = rows.length * rowH + 28;
  const x = (s) => L + (W - L - R) * s;
  let out = "";
  rows.forEach((c, i) => {
    const y = 4 + i * rowH;
    const sel = chosen && chosen.cid === c.cid;
    out += `<text x="0" y="${y + 14}" class="${sel ? "ink" : ""} mono">${sel ? "▶ " : ""}#${c.rank} ${esc(c.summary.length > 36 ? c.summary.slice(0, 35) + "…" : c.summary)}</text>`;
    let acc = 0;
    for (const f of c.contributions) {
      const w = x(acc + f.contribution) - x(acc);
      if (w > 0.5) out += `<rect x="${x(acc)}" y="${y + 4}" width="${Math.max(1, w - 2)}" height="12" rx="2" fill="${FEAT_COLOR[f.feature]}"><title>${esc(f.feature)}: similarity ${f.similarity} × weight ${f.weight} = ${f.contribution}\n${esc(f.detail)}</title></rect>`;
      acc += f.contribution;
    }
    out += `<text x="${x(c.score) + 6}" y="${y + 14}" class="ink mono">${c.score.toFixed(3)}${sel ? " selected" : ""}</text>`;
  });
  const yb = rows.length * rowH + 8;
  out += `<line x1="${x(rk.minScore)}" x2="${x(rk.minScore)}" y1="0" y2="${yb}" stroke="var(--text-secondary)" stroke-dasharray="3 3"/><text x="${x(rk.minScore)}" y="${yb + 12}" text-anchor="middle">min score ${rk.minScore}</text>`;
  out += `<line x1="${x(0)}" x2="${x(1)}" y1="${yb}" y2="${yb}" stroke="var(--axis)"/><text x="${x(0)}" y="${yb + 12}">0</text><text x="${x(1)}" y="${yb + 12}" text-anchor="end">1</text>`;
  const table = `<details><summary class="muted" style="cursor:pointer">Table view</summary><table><thead><tr><th>Candidate</th>${FEATURES.map((f) => `<th class="num">${f}</th>`).join("")}<th class="num">score</th></tr></thead><tbody>${rows
    .map((c) => `<tr><td class="mono">${esc(c.summary)}</td>${FEATURES.map((f) => { const k = c.contributions.find((x) => x.feature === f); return `<td class="num">${k ? `${k.similarity}×${k.weight}` : "–"}</td>`; }).join("")}<td class="num">${c.score}</td></tr>`)
    .join("")}</tbody></table></details>`;
  return `${legend(FEATURES.map((f) => [FEAT_COLOR[f], f]))}<svg viewBox="0 0 ${W} ${H}" width="${W}" style="max-width:100%;height:auto" role="img" aria-label="Candidate ranking">${out}</svg>${table}`;
}

// ------------------------------------------------------------- benchmark ---
const tpKey = (prof) => (prof.overall["D-tracepilot"] ? "D-tracepilot" : "D-full");

/** Bar = confirmed completion (with Wilson 95% whisker). Hollow tick = verified completion. */
function completionChart(overall, single) {
  const names = Object.keys(overall).sort();
  const W = 760, L = 210, R = 230, rowH = 30, H = names.length * rowH + 30;
  const x = (p) => L + (W - L - R) * p;
  let out = "";
  [0, 0.25, 0.5, 0.75, 1].forEach((g) => (out += `<line x1="${x(g)}" x2="${x(g)}" y1="0" y2="${H - 22}" stroke="var(--grid)"/><text x="${x(g)}" y="${H - 8}" text-anchor="middle">${g * 100}%</text>`));
  names.forEach((s, i) => {
    const m = overall[s], c = m.confirmedCompletion, v = m.verifiedCompletion, y = 6 + i * rowH;
    const col = single ? "var(--s1)" : STRAT_COLOR[s] || "var(--s1)";
    out += `<text x="0" y="${y + 14}" class="ink">${esc(STRAT_LABEL[s] || s)}</text>`;
    out += `<rect x="${x(0)}" y="${y + 3}" width="${Math.max(2, x(c.p) - x(0))}" height="14" rx="4" fill="${col}"><title>${esc(s)}: confirmed ${kn(c)} = ${pct(c.p)} ${ci(c)}; verified ${kn(v)} = ${pct(v.p)}</title></rect>`;
    out += `<line x1="${x(c.lo)}" x2="${x(c.hi)}" y1="${y + 10}" y2="${y + 10}" stroke="var(--text-primary)" stroke-width="1.5"/>`;
    out += `<rect x="${x(v.p) - 1.5}" y="${y}" width="3" height="20" fill="none" stroke="var(--text-primary)" stroke-width="1.5"><title>verified ${kn(v)}</title></rect>`;
    out += `<text x="${W - R + 10}" y="${y + 14}" class="ink mono">${kn(c)} · ${pct(c.p)} ${ci(c)}</text>`;
  });
  return `<div class="legend"><span>bar: confirmed completion · whisker: Wilson 95% interval · hollow tick: verified completion (ground truth only)</span></div><svg viewBox="0 0 ${W} ${H}" width="${W}" style="max-width:100%;height:auto" role="img" aria-label="Completion by strategy">${out}</svg>`;
}

function conditionMatrix(prof) {
  const names = Object.keys(prof.overall).sort();
  const conds = [...new Set(Object.keys(prof.byCondition).map((k) => k.split("|")[1]))].sort();
  const cell = (m) => {
    if (!m) return `<td class="cell muted">–</td>`;
    const p = m.confirmedCompletion.p ?? 0;
    const extra = [m.abstention.k ? `${m.abstention.k} abst` : "", m.incorrectAction.k ? `<span class="s-critical">${m.incorrectAction.k} wrong</span>` : "", m.duplicateSideEffect.k ? `<span class="s-critical">${m.duplicateSideEffect.k} dup</span>` : "", m.silentFailure.k ? `<span class="s-warning">${m.silentFailure.k} silent</span>` : ""].filter(Boolean).join(" · ");
    return `<td class="cell" style="background:rgba(51,140,237,${(0.08 + 0.55 * p).toFixed(2)})" title="confirmed ${kn(m.confirmedCompletion)}">${kn(m.confirmedCompletion)}<br><span class="muted" style="font-size:11px">${extra || "&nbsp;"}</span></td>`;
  };
  return `<table class="heat"><thead><tr><th>Strategy</th>${conds.map((c) => `<th class="num">${esc(c)}</th>`).join("")}</tr></thead><tbody>${names
    .map((s) => `<tr><td>${esc(STRAT_LABEL[s] || s)}</td>${conds.map((c) => cell(prof.byCondition[`${s}|${c}`])).join("")}</tr>`)
    .join("")}</tbody></table><p class="muted">Cell: confirmed completions / trials. Shade: confirmed rate (one hue). Below: abstentions, incorrect actions, duplicates, silent failures.</p>`;
}

/** One dot per trial; ticks at p50 and p95. */
function latencyStrip(prof) {
  const names = Object.keys(prof.overall).sort();
  const faulted = prof.trials.filter((t) => t.condition !== "clean");
  const max = Math.max(...faulted.map((t) => t.totalMs), 1000);
  const W = 760, L = 210, R = 20, rowH = 44, H = names.length * rowH + 30;
  const x = (ms) => L + ((W - L - R) * ms) / max;
  let out = "";
  for (let g = 0; g <= max; g += 1000) out += `<line x1="${x(g)}" x2="${x(g)}" y1="0" y2="${H - 22}" stroke="var(--grid)"/><text x="${x(g)}" y="${H - 8}" text-anchor="middle">${g / 1000}s</text>`;
  names.forEach((s, i) => {
    const y = 6 + i * rowH, m = prof.overall[s], col = STRAT_COLOR[s] || "var(--s1)";
    out += `<text x="0" y="${y + 16}" class="ink">${esc(STRAT_LABEL[s] || s)}</text>`;
    faulted.filter((t) => t.strategy === s).forEach((t) => {
      const jy = y + 6 + ((t.trial * 7919) % 17);
      out += `<circle cx="${x(t.totalMs)}" cy="${jy}" r="3" fill="${col}" fill-opacity=".75" stroke="var(--surface-1)" stroke-width="1"><title>${esc(t.task)} · ${esc(t.condition)} · ${t.totalMs} ms · ${esc(t.reported)}</title></circle>`;
    });
    for (const [q, ly] of [["p50", y + 1], ["p95", y + 34]]) {
      const v = m.latencyMs[q];
      out += `<line x1="${x(v)}" x2="${x(v)}" y1="${y + 4}" y2="${y + 25}" stroke="var(--text-primary)" stroke-width="2"><title>${q} ${v} ms</title></line><text x="${x(v)}" y="${ly}" text-anchor="middle" class="mono">${q}</text>`;
    }
  });
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" style="max-width:100%;height:auto" role="img" aria-label="Latency per trial">${out}</svg><p class="muted">One dot per faulted trial (total wall time, browser session excluded). Vertical marks: p50 and p95.</p>`;
}

function reconciliation(bench) {
  const rows = Object.entries(bench).map(([name, prof]) => {
    const k = tpKey(prof), m = prof.overall[k];
    const gap = prof.trials.filter((t) => t.strategy === k && t.condition !== "clean" && t.correct && !t.incorrect && !t.duplicate && t.reported !== "SUCCEEDED");
    const by = {};
    gap.forEach((t) => (by[t.condition] = (by[t.condition] || 0) + 1));
    return `<tr><td class="mono">${esc(name)}</td><td class="mono">${esc(k)}</td><td>${esc(prof.env.config.conditions.join(", "))}</td><td class="num">${m.n}</td><td class="num">${kn(m.confirmedCompletion)} · ${pct(m.confirmedCompletion.p)}</td><td class="num">${kn(m.verifiedCompletion)} · ${pct(m.verifiedCompletion.p)}</td><td>${Object.entries(by).map(([c, n]) => `${n} ${esc(c)}`).join(", ") || "–"}</td></tr>`;
  });
  return `<table><thead><tr><th>Profile</th><th>Strategy</th><th>Fault conditions</th><th class="num">Faulted trials (n)</th><th class="num">Confirmed</th><th class="num">Verified</th><th>Verified but not claimed</th></tr></thead><tbody>${rows.join("")}</tbody></table>
  <p class="muted">Percentages differ between profiles because the denominators differ: each profile uses a different task and fault grid. Verified exceeds confirmed where the server committed a write but the runtime correctly declined to claim success.</p>`;
}

function failedTrials(prof) {
  const names = [...new Set(prof.trials.map((t) => t.strategy))].sort();
  const conds = [...new Set(prof.trials.map((t) => t.condition))].sort();
  const id = "ft";
  setTimeout(() => {
    const draw = () => {
      const s = document.getElementById(`${id}-s`).value, c = document.getElementById(`${id}-c`).value, o = document.getElementById(`${id}-o`).value;
      const ok = (t) => t.correct && !t.incorrect && !t.duplicate;
      const rows = prof.trials.filter((t) => (!s || t.strategy === s) && (!c || t.condition === c) && (o === "all" || (o === "not-confirmed" ? !(t.reported === "SUCCEEDED" && ok(t)) : o === "harm" ? t.incorrect || t.duplicate || (t.reported === "SUCCEEDED" && !ok(t)) : t.reported === "ABSTAINED")));
      document.getElementById(`${id}-n`).textContent = `${rows.length} trials`;
      document.getElementById(`${id}-t`).innerHTML = rows.slice(0, 200).map((t) => `<tr><td class="num">${t.trial}</td><td class="mono">${esc(t.strategy)}</td><td>${esc(t.task)}</td><td class="mono">${esc(t.condition)}</td><td class="num">${t.seed}</td><td>${status(t.reported)}</td><td>${yesno(ok(t))}</td><td class="mono">${esc(t.failedAction || "")}</td><td class="muted">${esc(t.reason || "")}</td><td class="num">${t.totalMs}</td></tr>`).join("");
    };
    ["s", "c", "o"].forEach((k) => (document.getElementById(`${id}-${k}`).onchange = draw));
    draw();
  });
  const sel = (k, xs, all) => `<select id="${id}-${k}"><option value="">${all}</option>${xs.map((x) => `<option>${esc(x)}</option>`).join("")}</select>`;
  return `<div class="row">${sel("s", names, "all strategies")}${sel("c", conds, "all conditions")}<select id="${id}-o"><option value="not-confirmed">not confirmed</option><option value="harm">harm (wrong, duplicate, silent)</option><option value="abst">abstained</option><option value="all">all</option></select><span id="${id}-n" class="muted"></span></div>
  <table><thead><tr><th class="num">#</th><th>Strategy</th><th>Task</th><th>Condition</th><th class="num">Seed</th><th>Reported</th><th>Ground truth OK</th><th>Action</th><th>Reason</th><th class="num">ms</th></tr></thead><tbody id="${id}-t"></tbody></table>`;
}

async function renderBench(which) {
  const bench = await api("/api/bench");
  const names = Object.keys(bench);
  if (!names.length) {
    $view.innerHTML = `<h1>TraceBench</h1><p class="muted">No results on disk. Run <code>pnpm benchmark:smoke</code>.</p>`;
    return;
  }
  const p = bench[which] ? which : bench.standard ? "standard" : names[0];
  const prof = bench[p], e = prof.env;
  const isAbl = p === "ablation";
  $view.innerHTML = `<h1>TraceBench</h1><p class="sub">Synthetic fault-injection site. Not an official MiniWoB++, BrowserGym or WebArena result.</p>
  <div class="tabs">${names.map((n) => `<button class="${n === p ? "on" : ""}" onclick="location.hash='bench/${n}'">${esc(n)} · ${bench[n].trials.length} trials</button>`).join("")}</div>
  <div class="card"><h2>Run environment</h2><p class="mono muted" style="margin:0">commit ${esc((e.git.commit || "").slice(0, 10))}${e.git.dirty ? " (dirty)" : ""} · provider ${esc(e.provider)} · ${esc(e.browser)} · ${e.hardware.cpus} CPU · concurrency ${e.config.concurrency} · action budget ${e.config.actionTimeoutMs} ms · seeds ${e.config.seeds.join(", ")} · ${esc(e.startedAt)}</p>
  <div class="row" style="margin-top:8px">${["trials.csv", "trials.jsonl", "summary.json"].map((f) => `<a href="/results/${esc(p)}/${f}">download ${f}</a>`).join(" · ")}</div></div>
  <div class="card" style="margin-top:14px"><h2>${isAbl ? "Ablation: confirmed completion by variant" : "Completion by strategy"} · faulted trials</h2>${completionChart(prof.overall, isAbl)}
  <h3>Safety outcomes (counts over faulted trials)</h3><table><thead><tr><th>Strategy</th><th class="num">n</th><th class="num">Incorrect action</th><th class="num">Duplicate side effect</th><th class="num">Silent failure</th><th class="num">Abstained</th><th class="num">Recoveries verified</th><th class="num">False recoveries</th></tr></thead><tbody>${Object.entries(prof.overall)
    .sort()
    .map(([s, m]) => `<tr><td>${esc(STRAT_LABEL[s] || s)}</td><td class="num">${m.n}</td><td class="num ${m.incorrectAction.k ? "s-critical" : ""}">${m.incorrectAction.k}</td><td class="num ${m.duplicateSideEffect.k ? "s-critical" : ""}">${m.duplicateSideEffect.k}</td><td class="num ${m.silentFailure.k ? "s-warning" : ""}">${m.silentFailure.k}</td><td class="num">${m.abstention.k}</td><td class="num">${m.recoverySuccess.n ? kn(m.recoverySuccess) : "–"}</td><td class="num">${m.falseRecovery.n ? kn(m.falseRecovery) : "–"}</td></tr>`)
    .join("")}</tbody></table>
  <p class="muted">Clean control: ${Object.entries(prof.clean).sort().map(([s, m]) => `${esc(s)} ${kn(m.confirmedCompletion)}`).join(" · ")} confirmed.</p></div>
  <div class="card" style="margin-top:14px"><h2>Reconciling the reported percentages</h2>${reconciliation(bench)}</div>
  <div class="card" style="margin-top:14px"><h2>By fault condition</h2>${conditionMatrix(prof)}</div>
  <div class="card" style="margin-top:14px"><h2>Latency distribution</h2>${latencyStrip(prof)}</div>
  <div class="card" style="margin-top:14px"><h2>Trial inspection</h2>${failedTrials(prof)}</div>`;
}

// -------------------------------------------------------------- external ---
const DECISION_CLASS = { adopted: "s-good", rejected: "s-critical", exploratory: "s-warning", pending: "s-SKIPPED", "not built": "s-SKIPPED" };
const pctCell = (c) => (c && c.n ? `${c.k}/${c.n}<br><span class="muted">${c.lo === null ? "" : `[${Math.round(100 * c.lo)}, ${Math.round(100 * c.hi)}]`}</span>` : "");
const harm = (c) => [c.wrong && `${c.wrong} wrong`, c.duplicate && `${c.duplicate} dup`, c.silent && `${c.silent} silent`].filter(Boolean).join(" · ");

/** One horizontal bar per strategy: verified completion on faulted trials. Single series, so no legend; harm is printed as text. */
function faultedBars(e) {
  const W = 560, L = 110, rowH = 22, H = e.strategies.length * rowH + 22;
  const x = (p) => L + (W - L - 150) * p;
  let out = "";
  e.strategies.forEach((s, i) => {
    const c = e.faulted[s], y = 4 + i * rowH, p = c.n ? c.k / c.n : 0;
    out += `<text x="0" y="${y + 13}" class="ink mono">${esc(s)}</text>`;
    out += `<rect x="${L}" y="${y + 3}" width="${Math.max(2, x(p) - L)}" height="12" rx="2" fill="var(--s1)"><title>${esc(s)}: ${c.k}/${c.n} verified on faulted trials; P50 ${c.p50} ms, P95 ${c.p95} ms</title></rect>`;
    out += `<text x="${x(p) + 6}" y="${y + 13}" class="mono">${c.k}/${c.n}</text>`;
    const h = harm(c);
    if (h) out += `<text x="${W - 140}" y="${y + 13}" class="mono" style="fill:var(--critical)">✕ ${esc(h)}</text>`;
  });
  out += `<line x1="${L}" x2="${x(1)}" y1="${H - 14}" y2="${H - 14}" stroke="var(--axis)"/><text x="${L}" y="${H - 2}">0%</text><text x="${x(1)}" y="${H - 2}" text-anchor="end">100%</text>`;
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" style="max-width:100%;height:auto" role="img" aria-label="Verified completion on faulted trials by strategy">${out}</svg>`;
}

function experimentCard(e) {
  const head = `<tr><th>Condition</th>${e.strategies.map((s) => `<th class="num">${esc(s)}</th>`).join("")}</tr>`;
  const rows = e.conditions.map((c) => `<tr><td class="mono">${esc(c)}</td>${e.strategies.map((s) => { const x = e.cells[s][c]; const h = harm(x); return `<td class="num">${pctCell(x)}${h ? `<br><span class="status s-critical">${esc(h)}</span>` : ""}</td>`; }).join("")}</tr>`).join("");
  const tot = `<tr><td><b>faulted total</b></td>${e.strategies.map((s) => `<td class="num"><b>${pctCell(e.faulted[s])}</b></td>`).join("")}</tr>`;
  const lat = `<tr><td class="muted">P50 / P95 ms (faulted)</td>${e.strategies.map((s) => `<td class="num muted">${e.faulted[s].p50} / ${e.faulted[s].p95}</td>`).join("")}</tr>`;
  return `<div class="card" style="margin-top:14px" id="exp-${esc(e.id)}"><h2>${esc(e.title)}</h2>
  <p class="sub">${esc(e.kind)} · pre-registration ${esc(e.prereg)} · commit <code>${esc(e.commit)}</code> · ${e.trials} trials · verified completion with Wilson 95% intervals</p>
  ${faultedBars(e)}<div style="overflow-x:auto"><table>${head}${rows}${tot}${lat}</table></div></div>`;
}

function calibrationCard(c) {
  if (!c) return "";
  const ss = [...new Set(c.dev.map((x) => x.s))], ms = [...new Set(c.dev.map((x) => x.m))];
  const grid = (g, label) => `<h3>${label}</h3><table class="heat"><tr><th>minMargin \\ minScore</th>${ss.map((s) => `<th class="num">${s.toFixed(2)}</th>`).join("")}</tr>${ms
    .map((m) => `<tr><td class="mono">${m.toFixed(3)}</td>${ss.map((s) => { const x = g.find((y) => y.s === s && y.m === m); const isDef = s === c.default.s && m === c.default.m; return `<td class="cell" title="${x.completed}/${x.n} verified, ${x.incorrect} incorrect, ${x.silent} silent">${isDef ? "<b>" : ""}${x.completed}${isDef ? "*</b>" : ""}${x.incorrect ? `<span class="status s-critical">${x.incorrect}</span>` : ""}</td>`; }).join("")}</tr>`)
    .join("")}</table>`;
  return `<div class="card" style="margin-top:14px"><h2>Threshold calibration sweep</h2><p class="sub">Verified completions at each grid point, replayed exactly from one permissive run per trial. * marks the default (0.55, 0.10), kept by the pre-registered rule. No grid point produced an incorrect action or a silent failure. The sweep did not include duplicate buttons, where the margin is known to matter.</p>
  <div class="grid g2"><div>${grid(c.dev, `dev split (${c.dev[0].n} trials), used for selection`)}</div><div>${c.holdout.length ? grid(c.holdout, `holdout split (${c.holdout[0].n} trials), evaluation only`) : ""}</div></div></div>`;
}

async function renderExternal() {
  const x = await api("/api/external");
  const ledger = `<table><thead><tr><th>Feature</th><th>Status</th><th>Evidence</th></tr></thead><tbody>${x.decisions.map((d) => `<tr><td>${esc(d.feature)}</td><td><span class="status ${DECISION_CLASS[d.status] || ""}">${esc(d.status)}</span></td><td class="muted">${esc(d.evidence)}</td></tr>`).join("")}</tbody></table>`;
  const nav = x.experiments.map((e) => `<a href="#external" onclick="document.getElementById('exp-${esc(e.id)}').scrollIntoView();return false">${esc(e.id.toUpperCase())}</a>`).join(" · ");
  $view.innerHTML = `<h1>External validation</h1><p class="sub">Every cell is recomputed from published <code>trials.jsonl</code> files (${x.experiments.reduce((s, e) => s + e.trials, 0)} trials). BreakingWeb DOM-fault sets are a modified benchmark. Strategies: B Playwright locators, S Similo (clean-room port), D TracePilot; suffixes are experimental options. "Wrong" means a click on a decoy, a swapped partner or another row's control, or a wrong-row change found by the evaluator.</p>
  <div class="card"><h2>Decision ledger</h2>${ledger}</div>
  <p class="muted" style="margin-top:14px">Jump to: ${nav}</p>
  ${x.experiments.map(experimentCard).join("")}
  ${calibrationCard(x.calibration)}`;
}
