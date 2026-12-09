/**
 * APME Web Dashboard — self-contained inline HTML.
 * Served at GET /apme by both Node.js daemon and Swift daemon.
 * No external dependencies — vanilla JS + CSS + fetch polling.
 *
 * Layout: left panel (runs list + tabs) | right panel (run detail).
 */

export function apmeDashboardHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>AgentDeck — Agent Performance Monitoring & Evaluation</title>
<style>
/* Palette derived from design/tokens.css. The dashboard ships as one
 * self-contained HTML string (WKWebView loads the bundled copy via the
 * in-process daemon), so the canonical CSS file can't be <link>'d: the
 * :root primitives below are a manual mirror of design/tokens.css §2,
 * gated by design/verify-tokens-sync.py against the bundled resource —
 * which is byte-identical to this renderer's output. Everything below
 * :root references var(--…) only; the checker flags any stray hex. */
:root{
/* === Design system primitives (mirrors design/tokens.css §2) === */
--ink-800:#15302f;--ink-700:#1f4544;--ink-500:#426664;--ink-300:#7c9694;
--kelp-500:#2f8a7c;--kelp-300:#6fb6a8;
--coral-500:#c0573a;--amber-500:#c8923a;
--ui-ok:#52D988;--ui-attn:#FFA93D;--ui-error:#FF6B6B;--ui-cyan:#3ED6E8;
--ui-idle-dark:#7a8a9c;--ui-popup-bg-dark:#0a1a2a;--ui-tty-text:#c8d0d8;
/* === Dashboard-local semantic aliases === */
--bg:var(--ui-popup-bg-dark);--surface:var(--ink-800);--border:var(--ink-700);
--text:var(--ui-tty-text);--muted:var(--ui-idle-dark);--dim:var(--ink-500);
--green:var(--ui-ok);--yellow:var(--ui-attn);--red:var(--ui-error);--blue:var(--ui-cyan);
--accent:var(--kelp-500);--amber:var(--amber-500);--orange:var(--ui-attn)
}
*{margin:0;padding:0;box-sizing:border-box}
body{background:var(--bg);color:var(--text);font-family:system-ui,-apple-system,sans-serif;font-size:13px;height:100vh;overflow:hidden}

/* ── Header ── */
header{display:flex;align-items:center;gap:10px;padding:12px 20px;border-bottom:1px solid var(--border);background:var(--surface)}
header h1{font-size:16px;font-weight:600;color:var(--text);display:flex;align-items:center;gap:8px}
.live{width:8px;height:8px;border-radius:50%;background:var(--green);animation:pulse 2s infinite}
@keyframes pulse{0%,100%{opacity:1}50%{opacity:0.3}}
header .status{margin-left:auto;font-size:11px;color:var(--dim)}

/* ── Split layout ── */
.split{display:flex;height:calc(100vh - 49px)}
.left{width:55%;min-width:400px;border-right:1px solid var(--border);display:flex;flex-direction:column;overflow:hidden}
.right{flex:1;min-width:0;overflow-y:auto;padding:20px;background:var(--bg);overflow-wrap:anywhere}
@media(max-width:800px){
  .split{flex-direction:column}
  .left{width:100%;min-width:0;flex:0 0 40%;border-right:0;border-bottom:1px solid var(--border)}
  .right{min-height:0;padding:16px}
  .tabs{overflow-x:auto}
}

/* ── Tabs ── */
.tabs{display:flex;gap:0;border-bottom:1px solid var(--border);background:var(--surface);flex-shrink:0}
.tab{padding:10px 16px;font-size:12px;font-weight:500;color:var(--dim);cursor:pointer;border:none;background:none;border-bottom:2px solid transparent;transition:all 0.15s}
.tab:hover{color:var(--muted)}
.tab.active{color:var(--accent);border-bottom-color:var(--accent)}

/* ── Table ── */
.table-wrap{flex:1;overflow-y:auto}
table{width:100%;border-collapse:collapse;font-size:12px}
th{position:sticky;top:0;text-align:left;color:var(--dim);font-weight:500;padding:8px 10px;background:var(--surface);border-bottom:1px solid var(--border);font-size:11px;text-transform:uppercase;letter-spacing:0.3px}
td{padding:7px 10px;border-bottom:1px solid color-mix(in srgb,var(--border) 50%,transparent);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:200px}
tr{cursor:pointer;transition:background 0.1s}
tr:hover td{background:color-mix(in srgb,var(--surface) 80%,transparent)}
tr.selected td{background:color-mix(in srgb,var(--accent) 15%,transparent);border-left:2px solid var(--accent)}
.task-col{max-width:250px;color:var(--muted);font-style:italic}

/* ── Scores / badges ── */
.score{font-weight:600;font-variant-numeric:tabular-nums}
.score-high{color:var(--green)}
.score-mid{color:var(--yellow)}
.score-low{color:var(--red)}
.score-na{color:var(--dim)}
.badge{font-size:10px;padding:2px 8px;border-radius:10px;font-weight:600;display:inline-block}
.badge-committed{background:color-mix(in srgb,var(--green) 18%,var(--bg));color:var(--green)}
.badge-abandoned{background:color-mix(in srgb,var(--red) 18%,var(--bg));color:var(--red)}
.badge-iterated{background:color-mix(in srgb,var(--yellow) 18%,var(--bg));color:var(--yellow)}
.badge-exploratory{background:var(--surface);color:var(--muted);border:1px solid var(--border)}
.badge-pending{background:var(--surface);color:var(--dim)}
.badge-cat{background:var(--surface);color:var(--accent);border:1px solid color-mix(in srgb,var(--accent) 30%,transparent);font-size:10px;padding:1px 6px;border-radius:4px}

/* ── Detail panel ── */
.detail-empty{display:flex;align-items:center;justify-content:center;height:100%;color:var(--dim);font-size:14px}
.detail-header{margin-bottom:16px}
.detail-header h2{font-size:16px;font-weight:600;color:var(--text);margin-bottom:4px}
.detail-header .meta-row{display:flex;gap:16px;flex-wrap:wrap;font-size:12px;color:var(--muted)}
.detail-header .meta-row span{display:flex;align-items:center;gap:4px}

.section{margin-bottom:16px}
.section-head{font-size:11px;color:var(--dim);text-transform:uppercase;letter-spacing:0.5px;padding-bottom:6px;margin-bottom:8px;border-bottom:1px solid var(--border);display:flex;align-items:center;justify-content:space-between}
.section-score{font-size:14px;font-weight:700}

.done-item,.missed-item{padding:4px 0;font-size:12px}
.done-item::before{content:'✓ ';color:var(--green);font-weight:700}
.missed-item::before{content:'✗ ';color:var(--red);font-weight:700}
.reasoning{font-size:12px;color:var(--muted);line-height:1.5;margin-top:8px;padding:10px;background:var(--surface);border-radius:6px;border-left:3px solid var(--accent)}

.metric-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:8px}
.metric-card{background:var(--surface);border-radius:8px;padding:12px;text-align:center}
.metric-card .val{font-size:22px;font-weight:700;font-variant-numeric:tabular-nums}
.metric-card .lbl{font-size:10px;color:var(--dim);text-transform:uppercase;margin-top:2px}

.composite-bar{height:8px;background:var(--surface);border-radius:4px;overflow:hidden;margin:8px 0}
.composite-fill{height:100%;border-radius:4px;transition:width 0.3s}

.turn-card{background:var(--surface);border-radius:6px;padding:10px 12px;margin-bottom:6px}
.turn-card .turn-idx{color:var(--accent);font-weight:600;font-size:11px}
.turn-card .turn-prompt{color:var(--text);font-size:12px;margin:4px 0}
.turn-card .turn-stats{font-size:11px;color:var(--dim);display:flex;gap:12px}

.weight-line{font-family:'SF Mono',Menlo,monospace;font-size:11px;color:var(--muted);margin-top:6px}

.vibe-bar{display:flex;gap:8px;margin-top:16px;padding-top:12px;border-top:1px solid var(--border)}
.vibe-btn{padding:8px 20px;border-radius:8px;border:none;cursor:pointer;font-size:13px;font-weight:600;transition:all 0.15s}
.vibe-btn:hover{transform:translateY(-1px);box-shadow:0 4px 12px rgba(0,0,0,0.3)}
.vibe-approve{background:color-mix(in srgb,var(--green) 22%,var(--bg));color:var(--green)}
.vibe-reject{background:color-mix(in srgb,var(--red) 22%,var(--bg));color:var(--red)}
.task-feedback-actions{flex-wrap:wrap}
.task-feedback-actions button{background:var(--surface);color:var(--text);border:1px solid var(--border)}
.vibe-current{font-size:11px;color:var(--dim);display:flex;align-items:center;margin-left:8px}

.panel{display:none}.panel.visible{display:block;height:100%}

/* ── Work board ── */
.work-tabs{display:flex;gap:4px;padding:8px 10px;background:var(--surface);border-bottom:1px solid var(--border);flex-wrap:wrap;align-items:center}
.work-tab{padding:3px 10px;border-radius:10px;font-size:11px;color:var(--dim);cursor:pointer;border:1px solid transparent;background:none}
.work-tab:hover{color:var(--muted)}
.work-tab.active{background:color-mix(in srgb,var(--accent) 15%,transparent);color:var(--accent);border-color:color-mix(in srgb,var(--accent) 30%,transparent)}
.work-tab .n{opacity:0.75;margin-left:3px;font-variant-numeric:tabular-nums}
.work-row{padding:9px 12px;border-bottom:1px solid color-mix(in srgb,var(--border) 50%,transparent);cursor:pointer}
.work-row:hover{background:color-mix(in srgb,var(--surface) 80%,transparent)}
.work-row.selected{background:color-mix(in srgb,var(--accent) 15%,transparent)}
.work-row.attn{box-shadow:inset 3px 0 0 var(--yellow)}
.work-title{display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--text);font-weight:600;min-width:0}
.work-title .t{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0}
.work-title .t.unnamed{color:var(--muted);font-weight:500;font-style:italic}
.work-sub{display:flex;gap:10px;flex-wrap:wrap;align-items:center;font-size:10.5px;color:var(--dim);margin-top:3px;font-variant-numeric:tabular-nums}
.session-link{appearance:none;background:transparent;color:var(--accent);border:1px solid color-mix(in srgb,var(--accent) 30%,transparent);border-radius:9px;padding:1px 6px;font:inherit;cursor:pointer;white-space:nowrap}
.session-link:hover{background:color-mix(in srgb,var(--accent) 12%,transparent);color:var(--text)}
.work-scope{display:none;align-items:center;gap:8px;padding:6px 10px;background:color-mix(in srgb,var(--accent) 9%,var(--surface));border-bottom:1px solid color-mix(in srgb,var(--accent) 25%,var(--border));font-size:11px;color:var(--muted)}
.work-scope code{color:var(--text);font-size:10.5px}
.work-scope .clear{margin-left:auto;background:transparent;color:var(--muted);border:1px solid var(--border);border-radius:9px;padding:1px 7px;cursor:pointer}
.chip{font-size:10px;padding:1px 7px;border-radius:9px;background:var(--surface);color:var(--muted);border:1px solid var(--border);white-space:nowrap}
.chip-ok{background:color-mix(in srgb,var(--green) 12%,transparent);color:var(--green);border-color:color-mix(in srgb,var(--green) 30%,transparent)}
.chip-warn{background:color-mix(in srgb,var(--yellow) 12%,transparent);color:var(--yellow);border-color:color-mix(in srgb,var(--yellow) 30%,transparent)}
.chip-bad{background:color-mix(in srgb,var(--red) 12%,transparent);color:var(--red);border-color:color-mix(in srgb,var(--red) 30%,transparent)}
/* Graph needs a column flex box so the canvas can claim the leftover height. */
.panel#panel-graph.visible{display:flex;flex-direction:column}
.activity-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;padding:10px;background:var(--surface);border-bottom:1px solid var(--border)}
.activity-card{background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:10px}
.activity-card .agent{font-size:11px;color:var(--muted);font-weight:600}
.activity-card .time{font-size:20px;font-weight:700;margin:4px 0;color:var(--text)}
.activity-card .count{font-size:10px;color:var(--dim)}
.empty{color:var(--dim);font-style:italic;padding:20px;text-align:center}
</style>
</head>
<body>
<header>
  <h1><span class="live"></span> Agent Performance Monitoring & Evaluation</h1>
  <span class="status" id="status">Loading...</span>
</header>

<div class="split">
  <!-- Left: runs list + tabs -->
  <div class="left">
    <div class="tabs">
      <button class="tab active" onclick="showTab('work')">Work</button>
      <button class="tab" onclick="showTab('activity')">Activity</button>
      <button class="tab" onclick="showTab('runs')">Runs</button>
      <button class="tab" onclick="showTab('tasks')">Tasks</button>
      <button class="tab" onclick="showTab('graph')">Graph</button>
      <button class="tab" onclick="showTab('recommend')">Compare</button>
      <button class="tab" onclick="showTab('scorecard')">Scorecard</button>
      <button class="tab" onclick="showTab('categories')">Categories</button>
    </div>
    <div class="table-wrap">
      <!-- Work board: task-first default view. One row = intent title +
           outcome/score, sub-line = boundary provenance chip + folded actions.
           Lifecycle sub-tabs are triage (attention first, then recency) and
           their badge counts come from the same SQL bucket definitions as the
           filter, so tab and rows cannot disagree. -->
      <div class="panel visible" id="panel-work">
        <div class="work-tabs" id="work-tabs"></div>
        <div style="display:flex;gap:6px;padding:6px 10px;background:var(--surface);border-bottom:1px solid var(--border);flex-wrap:wrap">
          <input id="w-q" placeholder="Search prompt / summary" oninput="workSearchDebounced()" style="background:var(--bg);color:var(--muted);border:1px solid var(--border);border-radius:4px;padding:4px 8px;font-size:11px;flex:1;min-width:140px">
          <select id="w-agent" onchange="loadWork(0)" style="background:var(--bg);color:var(--muted);border:1px solid var(--border);border-radius:4px;padding:4px 8px;font-size:11px"><option value="">All Agents</option></select>
          <select id="w-project" onchange="loadWork(0)" style="background:var(--bg);color:var(--muted);border:1px solid var(--border);border-radius:4px;padding:4px 8px;font-size:11px"><option value="">All Projects</option></select>
        </div>
        <div class="work-scope" id="work-scope"></div>
        <div id="work-rows"></div>
        <div id="work-pager" style="display:flex;gap:8px;align-items:center;justify-content:center;padding:10px;font-size:11px;color:var(--dim)"></div>
      </div>
      <div class="panel" id="panel-activity">
        <div class="activity-cards" id="activity-cards"></div>
        <table><thead><tr>
          <th>Agent</th><th>Task</th><th>Project</th><th>When</th><th>Time</th>
        </tr></thead><tbody id="activity-body"></tbody></table>
      </div>
      <div class="panel" id="panel-runs">
        <div style="display:flex;gap:6px;padding:8px 10px;background:var(--surface);border-bottom:1px solid var(--border);flex-shrink:0">
          <select id="f-agent" onchange="applyFilter()" style="background:var(--bg);color:var(--muted);border:1px solid var(--border);border-radius:4px;padding:4px 8px;font-size:11px"><option value="">All Agents</option></select>
          <select id="f-model" onchange="applyFilter()" style="background:var(--bg);color:var(--muted);border:1px solid var(--border);border-radius:4px;padding:4px 8px;font-size:11px"><option value="">All Models</option></select>
          <select id="f-project" onchange="applyFilter()" style="background:var(--bg);color:var(--muted);border:1px solid var(--border);border-radius:4px;padding:4px 8px;font-size:11px"><option value="">All Projects</option></select>
          <select id="f-cat" onchange="applyFilter()" style="background:var(--bg);color:var(--muted);border:1px solid var(--border);border-radius:4px;padding:4px 8px;font-size:11px"><option value="">All Categories</option></select>
          <select id="f-outcome" onchange="applyFilter()" style="background:var(--bg);color:var(--muted);border:1px solid var(--border);border-radius:4px;padding:4px 8px;font-size:11px"><option value="">All Outcomes</option></select>
        </div>
        <table><thead><tr>
          <th>Agent</th><th>Model</th><th>Project</th><th>Category</th><th>Score</th><th>Outcome</th><th>Vibe</th><th>Task</th><th>Time</th>
        </tr></thead><tbody id="runs-body"></tbody></table>
      </div>
      <!-- Tasks: every processed work unit, paged server-side. The Runs tab
           lists sessions; this lists the units the judge actually scores. -->
      <div class="panel" id="panel-tasks">
        <div style="display:flex;gap:6px;padding:8px 10px;background:var(--surface);border-bottom:1px solid var(--border);flex-shrink:0;flex-wrap:wrap;align-items:center">
          <input id="t-q" placeholder="Search prompt / summary" oninput="taskSearchDebounced()" style="background:var(--bg);color:var(--muted);border:1px solid var(--border);border-radius:4px;padding:4px 8px;font-size:11px;flex:1;min-width:140px">
          <select id="t-agent" onchange="loadTasks(0)" style="background:var(--bg);color:var(--muted);border:1px solid var(--border);border-radius:4px;padding:4px 8px;font-size:11px"><option value="">All Agents</option></select>
          <select id="t-project" onchange="loadTasks(0)" style="background:var(--bg);color:var(--muted);border:1px solid var(--border);border-radius:4px;padding:4px 8px;font-size:11px"><option value="">All Projects</option></select>
          <select id="t-cat" onchange="loadTasks(0)" style="background:var(--bg);color:var(--muted);border:1px solid var(--border);border-radius:4px;padding:4px 8px;font-size:11px"><option value="">All Categories</option></select>
          <select id="t-state" onchange="loadTasks(0)" style="background:var(--bg);color:var(--muted);border:1px solid var(--border);border-radius:4px;padding:4px 8px;font-size:11px"><option value="">All</option><option value="closed">Closed</option><option value="open">Open</option></select>
        </div>
        <table><thead><tr>
          <th>Task</th><th>Agent</th><th>Project</th><th>Category</th><th>Turns</th><th>Tools</th><th>Score</th><th>Outcome</th><th>Time</th>
        </tr></thead><tbody id="tasks-body"></tbody></table>
        <div id="tasks-pager" style="display:flex;gap:8px;align-items:center;justify-content:center;padding:10px;font-size:11px;color:var(--dim)"></div>
      </div>
      <!-- Graph: the row store as a property graph. Self-contained force
           layout — the dashboard ships as one inlined HTML document. -->
      <div class="panel" id="panel-graph">
        <div style="display:flex;gap:6px;padding:8px 10px;background:var(--surface);border-bottom:1px solid var(--border);flex-shrink:0;flex-wrap:wrap;align-items:center">
          <label style="font-size:11px;color:var(--dim)">Tasks <input id="g-limit" type="number" min="1" max="400" value="40" onchange="loadGraph()" style="width:56px;background:var(--bg);color:var(--muted);border:1px solid var(--border);border-radius:4px;padding:3px 6px;font-size:11px"></label>
          <label style="font-size:11px;color:var(--dim)">Min hub <input id="g-hub" type="number" min="1" max="20" value="2" onchange="loadGraph()" style="width:48px;background:var(--bg);color:var(--muted);border:1px solid var(--border);border-radius:4px;padding:3px 6px;font-size:11px"></label>
          <label style="font-size:11px;color:var(--dim)"><input id="g-turns" type="checkbox" onchange="loadGraph()"> turns</label>
          <label style="font-size:11px;color:var(--dim)"><input id="g-files" type="checkbox" checked onchange="loadGraph()"> files</label>
          <span id="g-stats" style="font-size:11px;color:var(--dim);margin-left:auto"></span>
        </div>
        <div style="position:relative;flex:1;min-height:420px">
          <canvas id="g-canvas" style="width:100%;height:100%;display:block;cursor:grab"></canvas>
          <div id="g-legend" style="position:absolute;left:10px;bottom:10px;font-size:10px;color:var(--dim);background:rgba(0,0,0,0.35);padding:6px 8px;border-radius:4px;line-height:1.7"></div>
          <div id="g-tip" style="position:absolute;display:none;pointer-events:none;background:var(--surface);border:1px solid var(--border);border-radius:4px;padding:6px 8px;font-size:11px;color:var(--muted);max-width:280px"></div>
        </div>
      </div>
      <div class="panel" id="panel-recommend"><div id="recommend-content" class="empty">Loading...</div></div>
      <div class="panel" id="panel-scorecard"><div id="scorecard-content" class="empty">Loading...</div></div>
      <div class="panel" id="panel-categories"><div id="categories-content" class="empty">Loading...</div></div>
    </div>
  </div>

  <!-- Right: detail -->
  <div class="right" id="detail-panel">
    <div class="detail-empty">Select an activity to view details</div>
  </div>
</div>

<script>
const B=location.origin;let selId=null;let allRuns=[];
let selTaskId=null,taskOffset=0,taskTotal=0,tasksLoaded=false,taskSearchTimer=null;const TASK_PAGE=50;
let graphSim=null;
let activityRows=[];
const AUTH=new URLSearchParams(location.search).get('token')||'';
function api(path){const sep=path.includes('?')?'&':'?';return B+path+(AUTH?sep+'token='+encodeURIComponent(AUTH):'')}

function showTab(n){
  document.querySelectorAll('.panel').forEach(p=>p.classList.remove('visible'));
  document.querySelectorAll('.tab').forEach(t=>t.classList.remove('active'));
  document.getElementById('panel-'+n).classList.add('visible');
  event.target.classList.add('active');
  // Tasks and Graph load on first reveal, not at boot: both are server-paged
  // queries over the whole store, and the graph canvas cannot size itself
  // while its panel is display:none.
  if(n==='tasks'&&!tasksLoaded){tasksLoaded=true;loadTasks(0)}
  if(n==='graph'){requestAnimationFrame(()=>loadGraph())}
  if(n==='activity'){loadActivity()}
  if(n==='work'){loadWork(workOffset)}
}
function fs(s){if(s==null)return'<span class="score score-na">—</span>';const p=Math.round(s*100),c=p>=70?'high':p>=40?'mid':'low';return'<span class="score score-'+c+'">'+p+'%</span>'}
function fo(o){if(!o)return'';return'<span class="badge badge-'+esc(o)+'">'+esc(o)+'</span>'}
function fd(ms){if(ms==null)return'—';const s=Math.max(0,Math.round(ms/1000));return s>=3600?Math.floor(s/3600)+'h'+Math.floor((s%3600)/60)+'m':s>=60?Math.floor(s/60)+'m'+s%60+'s':s+'s'}
function esc(s){return String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;')}
function barColor(pct){return pct>=70?'var(--green)':pct>=40?'var(--yellow)':'var(--red)'}

async function loadActivity(){
  try{
    const r=await fetch(api('/apme/activity'));const d=await r.json();activityRows=d.rows||[];
    const cards=document.getElementById('activity-cards');
    cards.innerHTML=(d.agents||[]).map(a=>'<div class="activity-card"><div class="agent">'+esc(a.agentType)+'</div><div class="time">'+fd(a.durationMs)+'</div><div class="count">'+a.taskCount+' task'+(a.taskCount===1?'':'s')+'</div></div>').join('')||'<div class="empty">No activity yet</div>';
    const body=document.getElementById('activity-body');
    body.innerHTML=activityRows.map((x,i)=>'<tr onclick="selectActivity('+i+')"><td>'+esc(x.agentType)+'</td><td class="task-col" title="'+esc(x.task)+'">'+esc(x.task.slice(0,90))+'</td><td>'+esc(x.projectName||'—')+'</td><td>'+new Date(x.startedAt).toLocaleString([],{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'})+'</td><td>'+fd(x.durationMs)+'</td></tr>').join('')||'<tr><td colspan="5" class="empty">No collected tasks yet</td></tr>';
    if(document.getElementById('panel-activity').classList.contains('visible'))
      document.getElementById('status').textContent=activityRows.length+' tasks · '+new Date().toLocaleTimeString();
  }catch(e){document.getElementById('status').textContent='Error: '+e.message}
}
function selectActivity(i){
  const x=activityRows[i];if(!x)return;
  const merged=(x.provenance||[]).length>1?' · Swift + CLI merged':'';
  let h='<div class="detail-header"><h2>'+esc(x.task)+'</h2><div class="meta-row"><span>'+esc(x.agentType)+'</span><span>'+esc(x.projectName||'No project')+'</span><span>'+new Date(x.startedAt).toLocaleString()+' · '+fd(x.durationMs)+'</span></div></div>';
  h+='<div class="metric-grid"><div class="metric-card"><div class="val">'+x.turnCount+'</div><div class="lbl">Turns</div></div><div class="metric-card"><div class="val">'+((x.inputTokens||0)+(x.outputTokens||0)).toLocaleString()+'</div><div class="lbl">Tokens</div></div><div class="metric-card"><div class="val">'+(x.overallScore==null?'—':Math.round(x.overallScore*100)+'%')+'</div><div class="lbl">Score</div></div></div>';
  h+='<div class="section" style="margin-top:16px"><div class="section-head">Collection</div><div style="color:var(--muted);line-height:1.6">Duplicates are collapsed by agent, native session, task index and time overlap. Source records remain unchanged'+merged+'.</div></div>';
  document.getElementById('detail-panel').innerHTML=h;
}

function populateFilters(runs){
  const sets={agent:new Set(),model:new Set(),project:new Set(),cat:new Set(),outcome:new Set()};
  for(const r of runs){
    if(r.agentType)sets.agent.add(r.agentType);
    if(r.modelId)sets.model.add(r.modelId);
    if(r.projectName)sets.project.add(r.projectName);
    if(r.taskCategory)sets.cat.add(r.taskCategory);
    if(r.outcome)sets.outcome.add(r.outcome);
  }
  const fill=(id,vals)=>{const s=document.getElementById(id);const cur=s.value;const opts=s.querySelectorAll('option');
    while(s.options.length>1)s.remove(1);
    [...vals].sort().forEach(v=>{const o=document.createElement('option');o.value=v;o.textContent=v;s.add(o)});
    s.value=cur;};
  fill('f-agent',sets.agent);fill('f-model',sets.model);fill('f-project',sets.project);fill('f-cat',sets.cat);fill('f-outcome',sets.outcome);
}
function applyFilter(){renderRuns(allRuns)}
function filterRuns(runs){
  const fa=document.getElementById('f-agent').value;
  const fm=document.getElementById('f-model').value;
  const fp=document.getElementById('f-project').value;
  const fc=document.getElementById('f-cat').value;
  const fo2=document.getElementById('f-outcome').value;
  return runs.filter(r=>(!fa||r.agentType===fa)&&(!fm||r.modelId===fm)&&(!fp||r.projectName===fp)&&(!fc||r.taskCategory===fc)&&(!fo2||r.outcome===fo2));
}
function renderRuns(runs){
  const filtered=filterRuns(runs);
  const tb=document.getElementById('runs-body');
  tb.innerHTML=filtered.map(r=>{
      const sc=r.overallScore??r.compositeScore;
      const dur=r.endedAt&&r.startedAt?r.endedAt-r.startedAt:null;
      const task=r.taskPrompt?r.taskPrompt.slice(0,80):'';
      const tm=r.startedAt?new Date(r.startedAt).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}):'';
      const sel=r.id===selId?' class="selected"':'';
      const vb=r.vibe?.verdict==='approve'?'<span style="color:var(--green);font-weight:700">✓</span>':r.vibe?.verdict==='reject'?'<span style="color:var(--red);font-weight:700">✗</span>':'<span style="color:var(--dim)">—</span>';
      return'<tr'+sel+' data-run="'+esc(r.id)+'" onclick="selectRun(this.dataset.run)">'+
        '<td>'+esc(r.agentType||'—')+'</td>'+
        '<td>'+esc((r.modelId||'—').slice(0,16))+'</td>'+
        '<td>'+esc(r.projectName||'—')+'</td>'+
        '<td>'+(r.taskCategory?'<span class="badge-cat">'+esc(r.taskCategory)+'</span>':'—')+'</td>'+
        '<td>'+fs(sc)+'</td>'+
        '<td>'+fo(r.outcome)+'</td>'+
        '<td>'+vb+'</td>'+
        '<td class="task-col" title="'+esc(r.taskPrompt||'')+'">'+esc(task)+'</td>'+
        '<td>'+tm+(dur?' · '+fd(dur):'')+'</td></tr>';
    }).join('');
    if(!filtered.length)tb.innerHTML='<tr><td colspan="9" class="empty" style="padding:0">'+(runs.length?'No runs match filters':renderEmptyState())+'</td></tr>';
}
/**
 * Rich first-use empty state. Replaces a bare "No runs yet" message with
 * an onboarding card so new users understand what APME will do once they
 * run their first session. Kept inline (no template file) because the
 * dashboard ships as a single JS string for the daemon HTTP route.
 */
function renderEmptyState(){
  return '<div style="padding:48px 32px;text-align:center;line-height:1.6">'+
    '<div style="font-size:32px;margin-bottom:16px">📊</div>'+
    '<div style="font-size:16px;color:var(--muted);font-weight:600;margin-bottom:8px">No APME reports yet</div>'+
    '<div style="font-size:13px;color:var(--dim);max-width:420px;margin:0 auto 20px">'+
      'APME evaluates each coding agent session after it finishes — task quality, outcome, and vibe scores. Start Claude Code or Codex in your own workspace and come back here once it completes.'+
    '</div>'+
    '<div style="font-size:12px;color:var(--dim);border-top:1px solid var(--border);padding-top:16px;max-width:420px;margin:0 auto">'+
      '<div style="font-weight:600;margin-bottom:6px;color:var(--muted)">Quick start</div>'+
      '<div style="text-align:left;padding-left:16px">'+
        '<div>1. Enable AgentDeck hooks in Settings → Claude Code Hooks</div>'+
        '<div>2. Run your coding agent in your own workspace</div>'+
        '<div>3. When the agent finishes its turn, a row appears here</div>'+
      '</div>'+
    '</div>'+
  '</div>';
}
async function loadRuns(){
  try{
    const r=await fetch(api('/apme/runs?limit=50'));const d=await r.json();allRuns=(d.runs||[]).filter(r=>r.taskCategory!=='_empty'&&r.taskPrompt);
    populateFilters(allRuns);renderRuns(allRuns);
    if(document.getElementById('panel-runs').classList.contains('visible'))document.getElementById('status').textContent=allRuns.length+' runs · '+new Date().toLocaleTimeString();
  }catch(e){document.getElementById('status').textContent='Error: '+e.message}
}

function copyRunId(el){
  const id=el.dataset.run;
  navigator.clipboard.writeText(id);
  el.textContent='copied!';
  setTimeout(()=>{el.textContent=id.slice(0,12)},1000);
}
async function selectRun(id){
  selId=id;loadRuns();
  const el=document.getElementById('detail-panel');
  el.innerHTML='<div class="detail-empty">Loading...</div>';
  try{
    let r=await fetch(api('/apme/run/'+id));if(!r.ok)r=await fetch(api('/apme/run?id='+id));
    const d=await r.json();const run=d.run||{};const evals=d.evals||[];const turns=d.turns||[];const tasks=d.tasks||[];const vibe=d.vibe;

    // Normalize field names — Node.js uses snake_case, Swift may use camelCase in some paths.
    const startedAt=run.started_at??run.startedAt;
    const endedAt=run.ended_at??run.endedAt;
    const agentType=run.agent_type??run.agentType??'';
    const sessionId=run.session_id??run.sessionId??'';
    const modelId=run.model_id??run.modelId??'—';
    const projectName=run.project_name??run.projectName??'—';
    const taskPrompt=run.task_prompt??run.taskPrompt;
    const taskCategory=run.task_category??run.taskCategory;
    const outcome=run.outcome;
    const outcomeConf=run.outcome_confidence??run.outcomeConfidence??'';
    const effJson=run.efficiency_json??run.efficiencyJson;
    const compScore=run.composite_score??run.compositeScore;
    const layer1Skipped=run.layer1_skipped_reason??run.layer1SkippedReason;

    const dur=endedAt&&startedAt?endedAt-startedAt:null;
    const tm=startedAt?new Date(startedAt).toLocaleString():'—';

    let h='<div class="detail-header">';
    h+='<h2>'+esc(agentType)+' / '+esc(modelId)+' / '+esc(projectName)+'</h2>';
    h+='<div class="meta-row">';
    h+='<span>🕐 '+tm+(dur?' · '+fd(dur):'')+'</span>';
    if(taskCategory)h+='<span><span class="badge-cat">'+esc(taskCategory)+'</span></span>';
    h+='<span style="font-family:monospace;font-size:11px;color:var(--dim);cursor:pointer" data-run="'+esc(run.id)+'" onclick="copyRunId(this)" title="Click to copy full ID">'+esc(run.id.slice(0,12))+'</span>';
    if(sessionId)h+='<button class="session-link" data-session="'+esc(sessionId)+'" data-project="'+esc(projectName==='—'?'':projectName)+'" data-agent="'+esc(agentType)+'" onclick="openWorkSessionFrom(this,event)" title="Open every task collected from this native session">View session work</button>';
    h+='</div></div>';

    // Task prompt
    if(taskPrompt){
      h+='<div class="section"><div class="section-head">Task</div>';
      h+='<div style="line-height:1.6;color:var(--text)">'+esc(taskPrompt.slice(0,600))+'</div></div>';
    }

    // Active session notice
    if(!endedAt){
      h+='<div class="section" style="padding:10px 12px;background:color-mix(in srgb,var(--blue) 15%,transparent);border:1px solid color-mix(in srgb,var(--blue) 30%,transparent);border-radius:6px;color:var(--blue);font-size:12px">⏳ Session active — score, category, and outcome appear after the session ends.</div>';
    }else{
      // Completed but un-scored: no composite, no LLM/task/turn judge, no
      // deterministic, no manual review. Without this, the panel reads as a
      // bare header and the user can't tell whether evaluation failed, was
      // skipped, or a judge was never configured. Explain it and point at
      // the fix — the same judge-availability thread as the REVIEW guide.
      const scored=compScore!=null||evals.length>0;
      if(!scored){
        const reason=layer1Skipped?('deterministic checks skipped ('+esc(layer1Skipped)+') and no LLM judge ran'):'no evaluation ran for this task';
        h+='<div class="section" style="padding:10px 12px;background:color-mix(in srgb,var(--muted) 12%,transparent);border:1px solid var(--border);border-radius:6px;font-size:12px;color:var(--muted);line-height:1.5">🔍 Not evaluated — '+reason+'.<br>Turn on a judge (Anthropic API, OpenClaw, local MLX 8B+, or Apple Intelligence) in <code>apme.judge</code> to score future tasks. Tasks without a judge still record their trajectory, cost, and outcome — they just carry no quality score.</div>';
      }
    }

    // Composite score bar
    if(compScore!=null){
      const pct=Math.round(compScore*100);
      h+='<div class="section"><div class="section-head"><span>Composite Score</span><span class="section-score" style="color:'+barColor(pct)+'">'+pct+'%</span></div>';
      h+='<div class="composite-bar"><div class="composite-fill" style="width:'+pct+'%;background:'+barColor(pct)+'"></div></div>';
      const je=evals.find(e=>e.metric==='overall'&&e.layer==='llm_judge');
      h+='<div class="weight-line">Recorded estimate — inspect task reviews for judge provenance, evidence and your own assessment.</div>';
      h+='</div>';
    }

    // Outcome
    if(outcome){
      h+='<div class="section"><div class="section-head"><span>Outcome</span><span style="font-size:11px;color:var(--dim)">'+esc(String(outcomeConf).toUpperCase())+'</span></div>';
      h+=fo(outcome)+'</div>';
    }

    // Manual reviews (REVIEW deck button) — distinguished from the automatic
    // pipeline by the layer flag. score = risk weight (1=low, .5=med, 0=high).
    const mEvals=evals.filter(e=>e.layer==='manual_review');
    if(mEvals.length>0){
      h+='<div class="section"><div class="section-head"><span>Manual Reviews <span style="font-size:10px;color:var(--dim);border:1px solid var(--dim);border-radius:8px;padding:1px 6px;margin-left:6px">hand-run</span></span><span style="font-size:11px;color:var(--dim)">'+mEvals.length+'</span></div>';
      for(const e of mEvals){
        const risk=e.score>=1?'low':e.score>=0.5?'medium':'high';
        const rc=risk==='high'?'var(--red)':risk==='medium'?'var(--amber)':'var(--green)';
        let summary='',findings=0;
        if(e.raw){try{const r=JSON.parse(e.raw);summary=r.summary||'';findings=(r.findings||[]).length;}catch{}}
        h+='<div style="padding:6px 0;border-bottom:1px solid var(--border,rgba(255,255,255,.06))">';
        h+='<span style="color:'+rc+';font-weight:600;font-size:12px">RISK '+risk.toUpperCase()+'</span>';
        h+=' <span style="color:var(--dim);font-size:11px">'+findings+' finding'+(findings===1?'':'s')+' · '+esc(e.judgeModel||'?')+'</span>';
        if(summary)h+='<div style="font-size:12px;color:var(--muted);margin-top:2px">'+esc(summary.slice(0,300))+'</div>';
        h+='</div>';
      }
      h+='</div>';
    }

    // Judge
    const jEvals=evals.filter(e=>e.layer==='llm_judge');
    if(jEvals.length>0){
      const ov=jEvals.find(e=>e.metric==='overall');
      h+='<div class="section"><div class="section-head"><span>LLM Judge</span>'+fs(ov?.score)+'</div>';
      h+='<div class="metric-grid">';
      for(const e of jEvals.filter(e=>e.metric!=='overall')){
        const p=Math.round(e.score*100);
        h+='<div class="metric-card"><div class="val" style="color:'+barColor(p)+'">'+p+'%</div><div class="lbl">'+esc(e.metric.replace(/_/g,' '))+'</div></div>';
      }
      h+='</div>';
      if(ov?.raw){try{
        const raw=JSON.parse(ov.raw);
        if(raw.done?.length)for(const i of raw.done)h+='<div class="done-item">'+esc(i)+'</div>';
        if(raw.missed?.length)for(const i of raw.missed)h+='<div class="missed-item">'+esc(i)+'</div>';
        if(raw.reasoning)h+='<div class="reasoning">'+esc(raw.reasoning.slice(0,500))+'</div>';
      }catch{}}
      h+='</div>';
    }

    // Efficiency
    if(effJson){try{
      const eff=JSON.parse(effJson);
      h+='<div class="section"><div class="section-head">Efficiency</div><div class="metric-grid">';
      if(eff.diffLines!=null)h+='<div class="metric-card"><div class="val">'+eff.diffLines+'</div><div class="lbl">Lines Changed</div></div>';
      if(eff.tokensPerChange!=null)h+='<div class="metric-card"><div class="val">'+eff.tokensPerChange+'</div><div class="lbl">Tokens/Line</div></div>';
      if(eff.toolEfficiency!=null)h+='<div class="metric-card"><div class="val">'+eff.toolEfficiency+'</div><div class="lbl">Lines/Tool Call</div></div>';
      if(eff.timeToCompleteSec!=null)h+='<div class="metric-card"><div class="val">'+fd(eff.timeToCompleteSec*1000)+'</div><div class="lbl">Duration</div></div>';
      h+='</div></div>';
    }catch{}}

    // Deterministic
    const dEvals=evals.filter(e=>e.layer==='deterministic');
    if(dEvals.length>0){
      h+='<div class="section"><div class="section-head">Deterministic Checks</div>';
      for(const e of dEvals){
        const icon=e.score===1?'<span style="color:var(--green)">✓</span>':'<span style="color:var(--red)">✗</span>';
        let info='';
        if(e.raw){try{const r=JSON.parse(e.raw);info=' <span style="color:var(--dim);font-size:11px">('+esc(r.command)+', '+(r.durationMs?Math.round(r.durationMs/1000)+'s':'')+')</span>'}catch{}}
        h+='<div style="padding:4px 0">'+icon+' '+esc(e.metric)+info+'</div>';
      }
      h+='</div>';
    }else if(layer1Skipped){
      h+='<div class="section"><div class="section-head">Deterministic Checks</div>';
      h+='<div style="font-size:12px;color:var(--muted);line-height:1.5">LLM-only evaluation for this run. Deterministic project checks were skipped ('+esc(layer1Skipped)+').</div>';
      h+='</div>';
    }

    // Tasks — meaningful per-task units bounded by todo_complete/clear/session_end/manual/idle_gap
    if(tasks.length>0){
      h+='<div class="section"><div class="section-head">Tasks ('+tasks.length+')</div>';
      for(const tk of tasks){
        const idx=tk.task_index??tk.taskIndex??0;
        const sig=tk.boundary_signal??tk.boundarySignal??'open';
        const sigLabel=sig==='todo_complete'?'TODO done':sig==='clear'?'/clear':sig==='session_end'?'Session end':sig==='manual'?'Manual':sig==='idle_gap'?'Idle gap':sig;
        const summary=tk.summary||'';
        const cat=tk.task_category??tk.taskCategory;
        const cscore=tk.composite_score??tk.compositeScore;
        const oc=tk.outcome;
        const sa=tk.started_at??tk.startedAt;
        const ea=tk.ended_at??tk.endedAt;
        const dur=ea&&sa?fd(ea-sa):'open';
        const firstT=tk.first_turn_index??tk.firstTurnIndex;
        const lastT=tk.last_turn_index??tk.lastTurnIndex;
        const turnSpan=(firstT!=null&&lastT!=null)?(firstT===lastT?'turn '+firstT:'turns '+firstT+'–'+lastT):'';
        h+='<div class="turn-card">';
        h+='<div style="display:flex;align-items:center;justify-content:space-between;gap:8px">';
        h+='<span class="turn-idx">Task '+(idx+1)+'</span>';
        h+='<span style="font-size:11px;color:var(--dim)">'+esc(sigLabel)+(turnSpan?' · '+turnSpan:'')+' · '+dur+'</span>';
        if(cscore!=null)h+=fs(cscore);else h+='<span style="font-size:11px;color:var(--dim)">…</span>';
        h+='</div>';
        const ocGlyph=oc==='success'?'✓':oc==='partial'?'△':oc==='fail'?'✗':oc==='abandoned'?'⊘':'';
        const ocColor=oc==='success'?'var(--green)':oc==='fail'?'var(--red)':oc==='partial'?'var(--orange)':oc==='abandoned'?'var(--dim)':'var(--dim)';
        if(cat||oc)h+='<div style="margin-top:4px">'+(cat?'<span class="badge-cat">'+esc(cat)+'</span>':'')+(oc?' <span style="font-size:11px;color:'+ocColor+';margin-left:6px">'+ocGlyph+' '+esc(oc)+'</span>':'')+'</div>';
        if(summary)h+='<div style="color:var(--muted);font-size:12px;margin:6px 0 0;padding:6px 8px;background:var(--bg);border-radius:4px;border-left:2px solid var(--accent)">'+esc(summary.slice(0,500))+'</div>';
        h+='</div>';
      }
      h+='</div>';
    }

    // Turns
    if(turns.length>0){
      h+='<div class="section"><div class="section-head">Turns ('+turns.length+')</div>';
      for(const t of turns){
        const pr=t.prompt?esc(t.prompt.slice(0,150)):'(no prompt)';
        const d2=t.ended_at&&t.started_at?fd((t.ended_at-t.started_at)):'open';
        let timing={};try{timing=JSON.parse(t.efficiency_json??t.efficiencyJson??'{}')}catch{}
        const ciTime=Number.isFinite(timing.ci_wait_ms)&&timing.ci_wait_ms>0
          ? ' · CI '+fd(timing.ci_wait_ms)+' · active '+fd(timing.agent_active_ms) : '';
        const tc=t.tool_calls||0;const fm=t.files_modified||0;const fc=t.files_created||0;
        const resp=t.response?esc(t.response.slice(0,300)):'';
        // Turn-level judge score (mid-session eval)
        const te=t.turnEvals||[];const tov=te.find(e=>e.metric==='overall'&&e.layer==='turn_judge');
        const tRaw=tov?.raw?JSON.parse(tov.raw):null;
        h+='<div class="turn-card">';
        h+='<div style="display:flex;align-items:center;justify-content:space-between">';
        h+='<span class="turn-idx">Turn '+t.turn_index+'</span>';
        if(tov!=null)h+=fs(tov.score);else h+='<span style="font-size:11px;color:var(--dim)">—</span>';
        h+='</div>';
        h+='<div class="turn-prompt">"'+pr+'"</div>';
        if(resp)h+='<div style="color:var(--muted);font-size:12px;margin:4px 0;padding:6px 8px;background:var(--bg);border-radius:4px;border-left:2px solid var(--accent)">'+resp+(t.response&&t.response.length>300?'...':'')+'</div>';
        if(tRaw?.reasoning)h+='<div class="reasoning" style="font-size:11px;margin-top:4px">'+esc(tRaw.reasoning.slice(0,300))+'</div>';
        h+='<div class="turn-stats"><span>'+tc+' tools</span><span>'+fm+' edits</span><span>'+fc+' creates</span><span>'+d2+ciTime+'</span></div>';
        h+='</div>';
      }
      h+='</div>';
    }

    // Vibe + copy
    h+='<div class="vibe-bar">';
    h+='<button class="vibe-btn vibe-approve" data-run="'+esc(run.id)+'" data-verdict="approve" onclick="submitVibe(this.dataset.run,this.dataset.verdict)">👍 Approve</button>';
    h+='<button class="vibe-btn vibe-reject" data-run="'+esc(run.id)+'" data-verdict="reject" onclick="submitVibe(this.dataset.run,this.dataset.verdict)">👎 Reject</button>';
    h+='<button class="vibe-btn" style="background:var(--surface);color:var(--muted);border:1px solid var(--border);margin-left:auto" data-run="'+esc(run.id)+'" onclick="copyRunReport(this.dataset.run)">📋 Copy Report</button>';
    if(vibe)h+='<span class="vibe-current">'+esc(vibe.verdict)+(vibe.note?' — '+esc(vibe.note):'')+'</span>';
    h+='</div>';

    el.innerHTML=h;
  }catch(e){el.innerHTML='<div class="detail-empty">Error: '+esc(e.message)+'</div>'}
}

function reportUrl(){
  const url=new URL(location.href);
  // Reports leave the authenticated WebView. Query/fragment/userinfo are
  // navigation state, never part of an exportable report link.
  url.search='';url.hash='';url.username='';url.password='';
  return url.href;
}
function copyRunReport(rid){
  const el=document.getElementById('detail-panel');
  if(!el)return;
  // Build text report from the detail panel content
  const text=el.innerText.replace(/👍 Approve|👎 Reject|📋 Copy Report/g,'').trim();
  const header='Run: '+rid+'\\nURL: '+reportUrl();
  navigator.clipboard.writeText(header+'\\n\\n'+text).then(()=>{
    const btn=el.querySelector('[onclick*="copyRunReport"]');
    if(btn){const orig=btn.textContent;btn.textContent='Copied!';setTimeout(()=>btn.textContent=orig,1500)}
  });
}

async function submitVibe(rid,v){
  try{await fetch(api('/apme/vibe'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({runId:rid,verdict:v})});selectRun(rid)}
  catch(e){alert('Error: '+e.message)}
}

/* ── Tasks tab ──────────────────────────────────────────────────────────────
   The task unit is what the judge scores, but it used to be reachable only by
   drilling into a run — so there was no way to see everything processed. This
   pages server-side (the store holds thousands of units) and keeps its filters
   in the query rather than filtering a fetched page client-side, which would
   silently hide matches beyond the page. */
async function loadTasks(offset){
  taskOffset=offset||0;
  const body=document.getElementById('tasks-body');
  const p=new URLSearchParams();
  p.set('limit',String(TASK_PAGE));p.set('offset',String(taskOffset));
  const q=document.getElementById('t-q').value.trim();if(q)p.set('q',q);
  const ag=document.getElementById('t-agent').value;if(ag)p.set('agent',ag);
  const pr=document.getElementById('t-project').value;if(pr)p.set('project',pr);
  const ct=document.getElementById('t-cat').value;if(ct)p.set('category',ct);
  const st=document.getElementById('t-state').value;if(st)p.set('state',st);
  try{
    const r=await fetch(api('/apme/tasks?'+p.toString()));const d=await r.json();
    const tasks=d.tasks||[];taskTotal=d.total||0;
    fillTaskFacets(d.facets||{});
    if(!tasks.length){body.innerHTML='<tr><td colspan="9" class="empty">No tasks match</td></tr>';document.getElementById('tasks-pager').textContent='';return}
    let h='';
    for(const t of tasks){
      const label=t.summary||t.firstPrompt||('Task '+(t.taskIndex+1));
      // A unit whose replies were never archived can only be partly judged —
      // say so on the row instead of letting a blank score read as "not run".
      const gap=t.turnCount>t.answeredTurns
        ?' <span title="'+(t.turnCount-t.answeredTurns)+' turn(s) archived without a reply" style="color:var(--yellow)">◍</span>':'';
      h+='<tr'+(selTaskId===t.id?' class="selected"':'')+' data-task="'+esc(t.id)+'" onclick="selectTask(this.dataset.task)">'+
        '<td title="'+esc(label)+'">'+esc(label.slice(0,52))+gap+'</td>'+
        '<td>'+esc(t.agentType||'')+'</td>'+
        '<td>'+esc(t.projectName||'—')+'</td>'+
        '<td>'+(t.taskCategory?'<span class="badge-cat">'+esc(t.taskCategory)+'</span>':'—')+'</td>'+
        '<td>'+t.turnCount+'</td><td>'+t.toolCount+'</td>'+
        '<td>'+fs(t.overallScore)+'</td>'+
        '<td>'+(t.outcome?fo(t.outcome):(t.endedAt?'':'<span class="badge">open</span>'))+'</td>'+
        '<td>'+(t.startedAt?new Date(t.startedAt).toLocaleString():'—')+'</td></tr>';
    }
    body.innerHTML=h;
    const from=taskTotal?taskOffset+1:0,to=Math.min(taskOffset+tasks.length,taskTotal);
    document.getElementById('tasks-pager').innerHTML=
      '<button onclick="loadTasks('+Math.max(0,taskOffset-TASK_PAGE)+')" '+(taskOffset<=0?'disabled':'')+' style="background:var(--surface);color:var(--muted);border:1px solid var(--border);border-radius:4px;padding:3px 10px;cursor:pointer">Prev</button>'+
      '<span>'+from+'–'+to+' of '+taskTotal+'</span>'+
      '<button onclick="loadTasks('+(taskOffset+TASK_PAGE)+')" '+(to>=taskTotal?'disabled':'')+' style="background:var(--surface);color:var(--muted);border:1px solid var(--border);border-radius:4px;padding:3px 10px;cursor:pointer">Next</button>';
  }catch(e){body.innerHTML='<tr><td colspan="9" class="empty">Error: '+esc(e.message)+'</td></tr>'}
}
function fillTaskFacets(f){
  // Facets come from the whole store, not the current page, so a filter never
  // offers only what happens to be visible.
  const fill=(id,vals)=>{const s=document.getElementById(id);const cur=s.value;
    while(s.options.length>1)s.remove(1);
    (vals||[]).forEach(v=>{const o=document.createElement('option');o.value=v;o.textContent=v;s.add(o)});
    s.value=cur;};
  fill('t-agent',f.agents);fill('t-project',f.projects);fill('t-cat',f.categories);
}
function taskSearchDebounced(){clearTimeout(taskSearchTimer);taskSearchTimer=setTimeout(()=>loadTasks(0),250)}

/* ── Work board ────────────────────────────────────────────────────────────
   Task-first default view. Rows come from /apme/tasks (server-paged), whose
   ordering is attention-first, then recency. The lifecycle sub-tabs map to
   the endpoint's \`view\` buckets; badge counts ride the same response so a
   tab can never disagree with its rows. */
let workOffset=0,workTotal=0,workView='',workSearchTimer=null,workCounts=null,workSession='',workSessionMeta=null;const WORK_PAGE=50;let workTargetTaskIndex=null,workTargetStartedAt=null;
const WORK_VIEWS=[['','All'],['attention','Attention'],['judged','Judged'],['reported','Reported'],['inprogress','In progress'],['orphaned','Orphaned']];
const SIG_LABEL={todo_complete:'TODO done',clear:'/clear',session_end:'Session end',manual:'Manual',idle_gap:'Idle gap',orphaned:'Orphaned',open:'open'};
/* Boundary provenance: explicit (user/agent said so) > inferred (idle gap) >
   default (session end) > reaper (orphaned). The chip color says how much to
   trust the segmentation, not how well the task went. */
function sigChip(sig){
  const cls=(sig==='clear'||sig==='manual'||sig==='todo_complete')?'chip chip-ok'
    :sig==='idle_gap'?'chip chip-warn'
    :sig==='orphaned'?'chip chip-bad':'chip';
  return '<span class="'+cls+'" title="task boundary source">'+esc(SIG_LABEL[sig]||sig||'—')+'</span>';
}
function ago(ts){
  if(!ts)return'—';const s=Math.max(0,Math.round((Date.now()-ts)/1000));
  if(s<60)return s+'s ago';if(s<3600)return Math.floor(s/60)+'m ago';
  if(s<86400)return Math.floor(s/3600)+'h ago';return Math.floor(s/86400)+'d ago';
}
function renderWorkTabs(){
  const counts=workCounts||{};
  document.getElementById('work-tabs').innerHTML=WORK_VIEWS.map(([v,label])=>{
    const n=v===''?counts.all:counts[v];
    return '<button class="work-tab'+(workView===v?' active':'')+'" onclick="setWorkView(\\''+v+'\\')">'+label+
      (n!=null?'<span class="n">'+n+'</span>':'')+'</button>';
  }).join('')+'<span style="margin-left:auto;font-size:10px;color:var(--dim)">'+(workSession?'session · recent first':'attention first, then recency')+'</span>';
}
function setWorkView(v){workView=v;loadWork(0)}
function shortSession(id){
  if(!id)return'unknown';
  if(id.includes(':'))return id.length>22?'…'+id.slice(-20):id;
  return id.length>10?id.slice(0,8)+'…':id;
}
function renderWorkScope(){
  const el=document.getElementById('work-scope');
  if(!workSession){el.style.display='none';el.innerHTML='';return}
  const m=workSessionMeta||{};
  el.style.display='flex';
  el.innerHTML='<strong style="color:var(--accent)">Session</strong>'+
    (m.project?'<span>'+esc(m.project)+'</span>':'')+
    (m.agent?'<span class="chip">'+esc(m.agent)+'</span>':'')+
    '<code title="'+esc(workSession)+'">'+esc(shortSession(workSession))+'</code>'+
    '<span>'+workTotal+' task'+(workTotal===1?'':'s')+'</span>'+
    '<button class="clear" onclick="clearWorkSession()" title="Return to all sessions">All sessions ×</button>';
}
function setWorkSession(id,project,agent){
  if(!id)return;
  workSession=id;workSessionMeta={project:project||'',agent:agent||''};workView='';
  document.getElementById('w-q').value='';
  document.getElementById('w-agent').value='';
  document.getElementById('w-project').value='';
  loadWork(0);
}
function clearWorkSession(){workSession='';workSessionMeta=null;workView='';loadWork(0)}
function openWorkSessionFrom(el,ev){
  if(ev)ev.stopPropagation();
  const id=el.dataset.session||'';if(!id)return;
  const visible=document.getElementById('panel-work').classList.contains('visible');
  if(visible){setWorkSession(id,el.dataset.project||'',el.dataset.agent||'');return}
  // Switching from Run/Task detail: prime the scope first, then let showTab's
  // single load render it. Calling setWorkSession here would fetch twice.
  workSession=id;workSessionMeta={project:el.dataset.project||'',agent:el.dataset.agent||''};workView='';
  document.getElementById('w-q').value='';
  document.getElementById('w-agent').value='';
  document.getElementById('w-project').value='';
  showTabById('work');
}
async function loadWork(offset){
  workOffset=offset||0;
  const rowsEl=document.getElementById('work-rows');
  const p=new URLSearchParams();
  p.set('limit',String(WORK_PAGE));p.set('offset',String(workOffset));
  if(!workSession)p.set('sort','attention');
  if(workView)p.set('view',workView);
  if(workSession)p.set('session',workSession);
  const q=document.getElementById('w-q').value.trim();if(q)p.set('q',q);
  const ag=document.getElementById('w-agent').value;if(ag)p.set('agent',ag);
  const pr=document.getElementById('w-project').value;if(pr)p.set('project',pr);
  try{
    const r=await fetch(api('/apme/tasks?'+p.toString()));
    if(!r.ok)throw new Error('HTTP '+r.status);
    const d=await r.json();
    const tasks=d.tasks||[];workTotal=d.total||0;workCounts=d.viewCounts||null;
    if(workTargetTaskIndex!=null){
      const target=tasks.find(t=>matchesNativeTaskTarget(t,workTargetTaskIndex,workTargetStartedAt));
      if(target){workTargetTaskIndex=null;selectTask(target.id)}
      else if(offset+tasks.length<workTotal&&tasks.length){loadWork(offset+WORK_PAGE);return}
      else{workTargetTaskIndex=null;document.getElementById('detail-panel').innerHTML='<div class="detail-empty">This task is not in the active daemon history. The activity may belong to another local store.</div>'}
    }
    if(workSession&&tasks[0])workSessionMeta={project:tasks[0].projectName||'',agent:tasks[0].agentType||''};
    renderWorkTabs();
    renderWorkScope();
    // A page that shrank under us (idle-gap closes, filters) leaves a stale
    // offset past the new total — clamp back instead of rendering an empty
    // page with no pager (which the 15s tick would then refetch forever).
    if(!tasks.length&&workTotal>0&&workOffset>0){
      loadWork(Math.max(0,Math.floor((workTotal-1)/WORK_PAGE)*WORK_PAGE));
      return;
    }
    const fill=(id,vals)=>{const s=document.getElementById(id);const cur=s.value;
      while(s.options.length>1)s.remove(1);
      (vals||[]).forEach(v=>{const o=document.createElement('option');o.value=v;o.textContent=v;s.add(o)});
      s.value=cur;};
    fill('w-agent',(d.facets||{}).agents);fill('w-project',(d.facets||{}).projects);
    if(!tasks.length){rowsEl.innerHTML='<div class="empty">No tasks in this view</div>';document.getElementById('work-pager').textContent='';return}
    let h='';
    for(const t of tasks){
      // Summary-first, like the timeline SSOT: the judge's outcome sentence
      // outranks the intent title; the intent covers the unjudged majority.
      const label=t.summary||t.title||('Task '+(t.taskIndex+1));
      const unnamed=!t.title&&!t.summary;
      const gap=t.turnCount>t.answeredTurns
        ?'<span title="'+(t.turnCount-t.answeredTurns)+' turn(s) archived without a reply" style="color:var(--yellow)">◍</span>':'';
      const open=!t.endedAt;
      const NG={no_reply:'no reply captured',aborted_only:'ended by the client',trivial:'trivial exchange',notification_only:'background-task notice, no request'};
      const score=t.overallScore!=null?'<span title="AI estimate; open the task to review its evidence">AI '+fs(t.overallScore)+'</span>'
        :open?'<span class="badge badge-pending">open</span>'
        :t.notGradeable?'<span class="chip" title="the judge declined this task: '+esc(NG[t.notGradeable]||t.notGradeable)+'" style="color:var(--dim)">not graded · '+esc(NG[t.notGradeable]||t.notGradeable)+'</span>'
        :'<span style="font-size:10px;color:var(--dim)">unjudged</span>';
      // Cost basis grammar: bare $ only for a KNOWN figure, ≈$ for estimates.
      const cost=t.costUsd!=null?(t.costKnown?'$':'≈$')+t.costUsd.toFixed(2):'';
      const turns=t.turnCount?t.turnCount+' turn'+(t.turnCount===1?'':'s'):'';
      h+='<div class="work-row'+(t.attention?' attn':'')+(selTaskId===t.id?' selected':'')+'" id="wr-'+esc(t.id)+'" data-task="'+esc(t.id)+'" onclick="selectTask(this.dataset.task)">'+
        '<div class="work-title"><span class="t'+(unnamed?' unnamed':'')+'" title="'+esc(t.firstPrompt||label)+'">'+esc(label)+'</span>'+gap+
          (t.outcome?fo(t.outcome):'')+score+'</div>'+
        '<div class="work-sub">'+
          sigChip(open?'open':t.boundarySignal)+
          '<span class="chip">'+esc(t.agentType||'—')+'</span>'+
          (t.sessionId?'<button class="session-link" data-session="'+esc(t.sessionId)+'" data-project="'+esc(t.projectName||'')+'" data-agent="'+esc(t.agentType||'')+'" onclick="openWorkSessionFrom(this,event)" title="Show all work in this session">'+esc(t.projectName||'No project')+' · '+esc(shortSession(t.sessionId))+'</button>':'')+
          (t.taskCategory?'<span class="badge-cat">'+esc(t.taskCategory)+'</span>':'')+
          (t.coordination?'<span class="chip" title="subagent dispatches / agent-to-agent messages" style="color:var(--accent);border-color:color-mix(in srgb,var(--accent) 30%,transparent)">'+
            (t.coordination.dispatches?'⑂×'+t.coordination.dispatches:'')+
            (t.coordination.dispatches&&t.coordination.messages?' ':'')+
            (t.coordination.messages?'✉×'+t.coordination.messages:'')+'</span>':'')+
          (t.actionFold?'<span>'+esc(t.actionFold)+'</span>':'')+
          (turns?'<span>'+turns+'</span>':'')+
          (cost?'<span>'+cost+'</span>':'')+
          '<span style="margin-left:auto">'+ago(t.startedAt)+'</span>'+
        '</div></div>';
    }
    rowsEl.innerHTML=h;
    const from=workTotal?workOffset+1:0,to=Math.min(workOffset+tasks.length,workTotal);
    document.getElementById('work-pager').innerHTML=
      '<button onclick="loadWork('+Math.max(0,workOffset-WORK_PAGE)+')" '+(workOffset<=0?'disabled':'')+' style="background:var(--surface);color:var(--muted);border:1px solid var(--border);border-radius:4px;padding:3px 10px;cursor:pointer">Prev</button>'+
      '<span>'+from+'–'+to+' of '+workTotal+'</span>'+
      '<button onclick="loadWork('+(workOffset+WORK_PAGE)+')" '+(to>=workTotal?'disabled':'')+' style="background:var(--surface);color:var(--muted);border:1px solid var(--border);border-radius:4px;padding:3px 10px;cursor:pointer">Next</button>';
    if(document.getElementById('panel-work').classList.contains('visible'))
      document.getElementById('status').textContent=workTotal+' tasks · '+new Date().toLocaleTimeString();
  }catch(e){
    // Both daemons serve /apme/tasks now (Swift since 2026-08-29), but an
    // OLDER Swift daemon build may not — say which capability is missing
    // instead of a bare error, so a degraded board is a labeled state.
    rowsEl.innerHTML='<div class="empty">Task list unavailable ('+esc(e.message)+').<br>'+
      'An older daemon build may not serve /apme/tasks; Activity and Runs tabs still work.</div>';
    document.getElementById('work-pager').textContent='';
  }
}
function workSearchDebounced(){clearTimeout(workSearchTimer);workSearchTimer=setTimeout(()=>loadWork(0),250)}

function jsonObject(value){try{const parsed=typeof value==='string'?JSON.parse(value):value;return parsed&&typeof parsed==='object'&&!Array.isArray(parsed)?parsed:{}}catch{return {}}}
function taskReviewState(d){
  const t=d.task||{},e=d.evaluation||{},a=e.attempt||{};
  const notes=jsonObject(t.notesJson??t.notes_json),score=d.overallScore??t.compositeScore??t.composite_score;
  if(score!=null&&a.status==='failed')return {label:'AI estimate available; latest evaluation failed',detail:'The retained estimate is from an earlier judgement. Inspect its source and time below.'};
  if(score!=null)return {label:'AI estimate available',detail:'An AI judgement is an estimate, not a verified success rate.'};
  if(!(t.endedAt??t.ended_at))return {label:'Task in progress',detail:'The task has not closed. A task-level judgement is not due yet.'};
  if(notes.notGradeable){
    const reasons={no_reply:'No assistant reply was captured. Check the session capture settings.',aborted_only:'Only an interrupted or aborted response was recorded.',trivial:'The exchange is too small to evaluate meaningfully.',notification_only:'Background notification, with no user request to judge.'};
    return {label:notes.notGradeable==='no_reply'?'Insufficient evidence':'Excluded from evaluation',detail:reasons[notes.notGradeable]||('Excluded: '+notes.notGradeable)};
  }
  if(e.enabled===false||a.reason==='disabled')return {label:'Evaluation disabled',detail:'Enable evaluation in Agent evaluation settings for future attempts.'};
  if(a.status==='failed')return {label:'Evaluation failed',detail:a.reason==='invalid_verdict'?'The judge returned no usable verdict. Check the selected judge and its capacity.':'The judge request failed or produced no response. Check the selected backend and its availability. Eligible tasks can be retried by the background evaluator.'};
  if(a.status==='blocked')return {label:'Evaluation blocked',detail:'Evaluation could not start: '+(a.reason||'required evidence or rubric unavailable')+'. Check evaluation settings and captured evidence.'};
  if(a.status==='running')return {label:'Evaluation requested',detail:'A judge attempt started. Live progress is unavailable; if no result appears, check the backend. The request may have been interrupted.'};
  return {label:'Evaluation pending / unknown',detail:'No successful judgement or recorded attempt is available. It may be awaiting scheduling or backend readiness; older history has no attempt record.'};
}
function taskReviewHtml(d){
  const t=d.task||{},evals=d.evals||[],state=taskReviewState(d);
  const judge=evals.filter(e=>e.layer==='task_judge'&&e.metric==='overall').reverse().sort((a,b)=>(b.createdAt??b.created_at??0)-(a.createdAt??a.created_at??0))[0];
  const meta=jsonObject(judge?.raw||t.notesJson||t.notes_json),feedback=d.feedback;
  let h='<div class="section"><div class="section-head"><span>Evaluation status</span></div><strong>'+esc(state.label)+'</strong> <button data-task="'+esc(t.id)+'" onclick="selectTask(this.dataset.task)">Refresh status</button><p>'+esc(state.detail)+'</p>';
  const attempt=d.evaluation?.attempt;
  if(attempt?.updatedAt)h+='<div class="meta-row">Last attempt: '+esc(new Date(attempt.updatedAt).toLocaleString())+'</div>';
  if(judge){
    h+='<div class="meta-row">Judge: '+esc(judge.judgeModel??judge.judge_model??'not recorded')+' · rubric '+esc(judge.rubricVer??judge.rubric_ver??'not recorded')+' · '+esc(new Date(judge.createdAt??judge.created_at).toLocaleString())+'</div>';
  }
  if(meta.evidence)h+='<div class="meta-row">Prepared judge evidence ('+esc(meta.evidence.strategy)+'): '+(meta.evidence.turnIndices||[]).length+'/'+esc(meta.evidence.totalTurns)+' turns · '+(meta.evidence.eventIndices||[]).length+'/'+esc(meta.evidence.totalEvents)+' events. Backend context limits and character clipping still apply.</div>';
  h+='</div><div class="section"><div class="section-head"><span>AI judgement</span></div>';
  h+='<div style="white-space:pre-wrap">'+esc(meta.reasoning||'No recorded reasoning. Missing evidence is not proof of failure.')+'</div>';
  for(const [key,label] of [['done','Reported complete'],['missed','Reported missing']]){
    const items=Array.isArray(meta[key])?meta[key].filter(x=>typeof x==='string'):[];
    h+='<h4>'+label+'</h4>'+(items.length?'<ul>'+items.map(x=>'<li>'+esc(x)+'</li>').join('')+'</ul>':'<div class="meta-row">No items recorded</div>');
  }
  h+='</div><div class="section"><div class="section-head"><span>Your assessment</span></div><p>Stored for this task separately from the AI estimate. This does not rewrite scores or train the judge.</p>';
  if(feedback&&feedback.verdict!=='clear')h+='<div>Your assessment: <strong>'+esc(feedback.verdict)+'</strong> · '+esc(new Date(feedback.createdAt).toLocaleString())+'</div><div style="white-space:pre-wrap">'+esc(feedback.note||'')+'</div>';
  h+='<label for="task-feedback-note">Correction note (optional)</label><textarea id="task-feedback-note" style="width:100%;box-sizing:border-box;background:var(--surface);color:var(--text);border:1px solid var(--border)" rows="2"></textarea><div class="vibe-bar task-feedback-actions">';
  for(const [value,label] of [['completed','Completed'],['partial','Needs more work'],['incorrect','AI verdict incorrect'],['clear','Clear assessment']])h+='<button class="vibe-btn" data-task="'+esc(t.id)+'" data-verdict="'+value+'" onclick="submitTaskFeedback(this)">'+label+'</button>';
  h+='</div><div id="task-feedback-status" role="status"></div></div>';
  return h;
}
async function submitTaskFeedback(button){
  const taskId=button.dataset.task,verdict=button.dataset.verdict,status=document.getElementById('task-feedback-status');
  const note=document.getElementById('task-feedback-note').value;
  const buttons=button.parentElement?.querySelectorAll('button')||[button];buttons.forEach(b=>b.disabled=true);status.textContent='Saving…';
  try{
    const r=await fetch(api('/apme/task-feedback'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({taskId,verdict,note}),signal:AbortSignal.timeout(10000)});
    if(!r.ok)throw new Error('Correction was not saved (HTTP '+r.status+')');
    if(selTaskId===taskId)await selectTask(taskId);
  }catch(e){status.textContent=e.message;buttons.forEach(b=>b.disabled=false)}
}
function taskEvidenceHtml(d){
  const turns=d.turns||[],events=d.sample?.events||[],t=d.task||{};
  let h='<div class="section"><div class="section-head"><span>Recorded evidence</span></div>';
  h+='<div class="meta-row">Replies captured: '+turns.filter(t=>t.response).length+'/'+turns.length+' · Model: '+esc(t.modelId??t.model_id??'unknown')+' · Cost: '+((t.costKnown??t.cost_known)?'known':'unpriced')+'</div>';
  h+='<p>Only archived evidence is shown. Tool output is a recorded claim, not an independently verified test result. Judge inputs are bounded and preserve the first request, latest result and validation events; older evaluations may have used a different selection.</p>';
  if(turns.length){
    const first=turns[0],last=[...turns].reverse().find(t=>t.response);
    h+='<h4>Original request</h4><pre style="white-space:pre-wrap">'+esc((first.prompt||'').slice(0,6000))+'</pre>';
    if((first.prompt||'').length>6000)h+='<div>Request display clipped at 6000 characters.</div>';
    h+='<h4>Latest archived response</h4><pre style="white-space:pre-wrap">'+esc((last?.response||'No reply captured').slice(0,6000))+'</pre>';
    if((last?.response||'').length>6000)h+='<div>Response display clipped at 6000 characters.</div>';
  }
  const tools=events.filter(e=>e.kind==='tool');
  h+='<h4>Recent recorded tool evidence</h4>';
  if(!tools.length)h+='<div>No tool evidence captured.</div>';
  for(const e of tools.slice(-10))h+='<details><summary>'+esc(e.name||'tool')+' · '+esc(e.status||'status unknown')+'</summary><pre style="white-space:pre-wrap">'+esc(JSON.stringify({input:e.input,output:e.output,error:e.error,pruned:e.pruned},null,2).slice(0,6000))+'</pre></details>';
  if(tools.length>10)h+='<div>Showing latest 10 of '+tools.length+' tool events. Individual payload displays are limited to 6000 characters.</div>';
  return h+'</div>';
}

async function selectTask(id){
  selTaskId=id;
  const el=document.getElementById('detail-panel');
  el.innerHTML='<div class="detail-empty">Loading...</div>';
  try{
    const r=await fetch(api('/apme/tasks/'+encodeURIComponent(id)),{signal:AbortSignal.timeout(10000)});if(!r.ok)throw new Error('Task detail unavailable (HTTP '+r.status+')');const d=await r.json();if(selTaskId!==id)return;
    const t=d.task||{},run=d.run||{},turns=d.turns||[],evals=d.evals||[],sample=d.sample;
    // Normalize both casings like selectRun does — an older Swift daemon
    // build serves this detail with snake_case keys.
    const taskIndex=t.taskIndex??t.task_index;
    const startedAt=t.startedAt??t.started_at;
    const endedAt=t.endedAt??t.ended_at;
    const boundarySignal=t.boundarySignal??t.boundary_signal;
    const costUsd=t.costUsd??t.cost_usd;
    const taskSessionId=run.sessionId??run.session_id??'';
    const taskAgent=run.agentType||run.agent_type||'';
    const taskProject=run.projectName||run.project_name||'';
    let h='';
    h+='<div class="detail-header"><h2>'+esc(t.summary||('Task '+((taskIndex??0)+1)))+'</h2>';
    h+='<div class="meta-row"><span>'+esc(run.agentType||run.agent_type||'')+'</span><span>'+esc(t.modelId??t.model_id??sample?.model?.modelId??'unknown')+'</span>'+
       '<span>'+esc(run.projectName||run.project_name||'—')+'</span>'+
       '<span>'+(startedAt?new Date(startedAt).toLocaleString():'—')+'</span>'+
       '<span>'+(endedAt?fd(endedAt-startedAt):'<span style="color:var(--yellow)">open</span>')+'</span>'+
       '<span>boundary '+esc(boundarySignal||'—')+'</span>'+
       (taskSessionId?'<button class="session-link" data-session="'+esc(taskSessionId)+'" data-project="'+esc(taskProject)+'" data-agent="'+esc(taskAgent)+'" onclick="openWorkSessionFrom(this,event)" title="Open every task collected from this native session">View session work</button>':'')+
       '</div></div>';
    h+='<div class="section"><div class="metric-grid">'+
       '<div class="metric-card"><div class="lbl">AI estimate</div><div class="val">'+fs(d.overallScore??t.compositeScore??t.composite_score)+'</div></div>'+
       '<div class="metric-card"><div class="lbl">Turns</div><div class="val">'+turns.length+'</div></div>'+
       '<div class="metric-card"><div class="lbl">Events</div><div class="val">'+((sample&&sample.events?sample.events.length:0))+'</div></div>'+
       '<div class="metric-card"><div class="lbl">Cost</div><div class="val">'+(costUsd!=null&&(t.costKnown??t.cost_known)?'$'+costUsd.toFixed(4):'unpriced')+'</div></div>'+
       '</div></div>';
    h+=taskReviewHtml(d)+taskEvidenceHtml(d);
    if(evals.length){
      h+='<div class="section"><div class="section-head"><span>Evals</span></div><table><tbody>';
      for(const e of evals)h+='<tr><td>'+esc(e.layer)+'</td><td>'+esc(e.metric)+'</td><td>'+fs(e.score)+'</td></tr>';
      h+='</tbody></table></div>';
    }
    // The conversation. This is what the response-capture gap used to make
    // impossible to show: prompts with no replies beside them.
    h+='<div class="section"><div class="section-head"><span>Conversation</span></div>';
    if(!turns.length)h+='<div class="empty">No turns recorded</div>';
    for(const tu of turns){
      const prompt=tu.prompt||'',resp=tu.response;
      h+='<div style="margin-bottom:12px">'+
        '<div style="font-size:11px;color:var(--dim);margin-bottom:3px">turn '+tu.turn_index+'</div>'+
        '<div style="white-space:pre-wrap;font-size:12px;color:var(--muted);border-left:2px solid var(--accent);padding-left:8px">'+esc(prompt.slice(0,1200))+(prompt.length>1200?'… [display clipped]':'')+'</div>';
      h+= resp
        ? '<div style="white-space:pre-wrap;font-size:12px;color:var(--dim);border-left:2px solid var(--border);padding-left:8px;margin-top:6px">'+esc(resp.slice(0,2000))+(resp.length>2000?'… [display clipped]':'')+'</div>'
        : '<div style="font-size:11px;color:var(--yellow);padding-left:10px;margin-top:6px">reply not archived</div>';
      h+='</div>';
    }
    h+='</div>';
    el.innerHTML=h;
  }catch(e){if(selTaskId!==id)return;el.innerHTML='<div class="detail-empty">Error: '+esc(e.message)+'</div>'}
  // Move the selection highlight in place — a full list refetch just to move
  // a CSS class was the dashboard's most expensive click.
  if(document.getElementById('panel-work').classList.contains('visible')){
    document.querySelectorAll('.work-row.selected').forEach(r=>r.classList.remove('selected'));
    const row=document.getElementById('wr-'+id);if(row)row.classList.add('selected');
  } else loadTasks(taskOffset);
}

async function loadScorecard(){
  try{const r=await fetch(api('/apme/scorecard'));const d=await r.json();const c=d.scorecards||[];
  if(!c.length){document.getElementById('scorecard-content').innerHTML='<div class="empty">No scorecard data yet</div>';return}
  let h='<table><thead><tr><th>Model</th><th>Agent</th><th>Runs</th><th>Score</th><th>Tests</th><th>Cost</th><th>Avg $/quality</th></tr></thead><tbody>';
  for(const s of c)h+='<tr><td>'+esc(s.modelId)+'</td><td>'+esc(s.agentType)+'</td><td>'+s.runs+'</td><td>'+fs(s.avgOverall)+'</td><td>'+fs(s.avgTestsPass)+'</td><td>'+(s.totalCost!=null?'$'+s.totalCost.toFixed(2):'—')+'</td><td>'+(s.costPerQuality!=null?'$'+s.costPerQuality.toFixed(2):'—')+'</td></tr>';
  h+='</tbody></table>';document.getElementById('scorecard-content').innerHTML=h;
  }catch(e){document.getElementById('scorecard-content').innerHTML='<div class="empty">Error: '+esc(e.message)+'</div>'}
}

async function loadCategories(){
  try{const r=await fetch(api('/apme/categories'));const d=await r.json();const c=d.categories||[];
  if(!c.length){document.getElementById('categories-content').innerHTML='<div class="empty">No category data yet</div>';return}
  let h='<table><thead><tr><th>Category</th><th>Model</th><th>Runs</th><th>Score</th><th>Tests</th><th>Cost</th></tr></thead><tbody>';
  for(const s of c)h+='<tr><td><span class="badge-cat">'+esc(s.taskCategory)+'</span></td><td>'+esc(s.modelId)+'</td><td>'+s.runs+'</td><td>'+fs(s.avgOverall)+'</td><td>'+fs(s.avgTestsPass)+'</td><td>'+(s.totalCost!=null?'$'+s.totalCost.toFixed(2):'—')+'</td></tr>';
  h+='</tbody></table>';document.getElementById('categories-content').innerHTML=h;
  }catch(e){document.getElementById('categories-content').innerHTML='<div class="empty">Error: '+esc(e.message)+'</div>'}
}

/** Task comparisons use the daemon's eligibility, availability and cost policy. */
const COMPARISON_REQUEST_TIMEOUT_MS=10000;
async function loadRecommend(){
  const el=document.getElementById('recommend-content');
  try{
    const r=await fetch(api('/apme/samples'),{signal:AbortSignal.timeout(COMPARISON_REQUEST_TIMEOUT_MS)});
    if(!r.ok)throw new Error('Comparison data unavailable');
    const d=await r.json();
    const categories=[...new Set((d.scorecards||[]).map(s=>s.taskCategory).filter(Boolean))].sort();
    const groups=await Promise.all(categories.map(async category=>{
      const response=await fetch(api('/apme/recommend'),{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({taskKind:category}),signal:AbortSignal.timeout(COMPARISON_REQUEST_TIMEOUT_MS)});
      if(!response.ok)throw new Error('Comparison policy unavailable');
      const result=await response.json();
      if(!Number.isFinite(result.minSamples))throw new Error('Update AgentDeck to enable task comparisons');
      return {category,...result};
    }));
    const eligible=groups.filter(g=>(g.candidates||[]).length);
    if(!eligible.length){el.innerHTML='<div class="empty">Not enough evaluated tasks yet for a comparable model. Unknown, mixed and test models are excluded; each candidate needs enough evaluated tasks in the same category.</div>';return}
    let h='<div style="padding:12px 14px">';
    h+='<div style="font-size:12px;color:var(--muted);margin-bottom:14px;line-height:1.5">Observed task comparisons across all recorded history. AI estimates are not verified success rates. Candidates have at least '+groups[0].minSamples+' evaluated tasks in the same category; task difficulty and judge conditions may differ. Missing cost is unpriced. No default model is selected.</div>';
    for(const group of eligible){
      h+='<div style="margin-bottom:18px"><span class="badge-cat">'+esc(group.category)+'</span>';
      h+='<table style="margin-top:4px"><thead><tr><th>Agent</th><th>Model</th><th>AI estimate</th><th>Est. $/task</th><th>Tasks</th></tr></thead><tbody>';
      for(const candidate of group.candidates){
        h+='<tr><td>'+esc(candidate.agentType||'—')+'</td><td>'+esc(candidate.modelId||'—')+'</td><td>'+fs(candidate.expectedScore)+'</td><td>'+(candidate.expectedCostUsd!=null?'$'+candidate.expectedCostUsd.toFixed(4):'unpriced')+'</td><td>'+candidate.samples+'</td></tr>';
      }
      h+='</tbody></table></div>';
    }
    h+='</div>';el.innerHTML=h;
  }catch(e){el.innerHTML='<div class="empty">Error: '+esc(e.message)+'</div>'}
}

/* ── Graph tab ──────────────────────────────────────────────────────────────
   A force-directed view of /apme/graph. Hand-rolled rather than imported: the
   dashboard is served as one self-contained HTML document with no external
   fetches, so a CDN layout library is not an option.

   Colour is by node kind; radius by degree, so the derived hubs (a file many
   tasks touched, a tool used everywhere) are the ones that read as structural. */
// Canvas 2D can't resolve var() at draw time, so node colors are read off
// :root once — every value is a design token, keeping the file hex-free
// outside the :root mirror (design/verify-tokens-sync.py).
const cssTok=n=>getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const G_COLORS={run:cssTok('--ui-cyan'),task:cssTok('--ui-ok'),turn:cssTok('--ui-idle-dark'),session:cssTok('--amber-500'),project:cssTok('--kelp-300'),model:cssTok('--kelp-500'),agent:cssTok('--coral-500'),subagent:cssTok('--ui-cyan'),tool:cssTok('--ui-attn'),file:cssTok('--ink-300')};
const G_EDGE={contains:'rgba(148,163,184,0.35)',continues:'rgba(97,102,224,0.75)',produced:'rgba(234,179,8,0.30)',delegated:'rgba(34,211,238,0.55)',used:'rgba(249,115,22,0.30)',touched:'rgba(148,163,184,0.25)'};

async function loadGraph(){
  const stats=document.getElementById('g-stats');
  const p=new URLSearchParams();
  p.set('limit',document.getElementById('g-limit').value||'40');
  p.set('minHubDegree',document.getElementById('g-hub').value||'2');
  p.set('turns',document.getElementById('g-turns').checked?'1':'0');
  p.set('files',document.getElementById('g-files').checked?'1':'0');
  stats.textContent='Loading...';
  try{
    const r=await fetch(api('/apme/graph?'+p.toString()));const d=await r.json();
    const s=d.stats||{};
    // Say what was left out. A truncated graph that looks complete is worse
    // than no graph — the shape would read as the whole history.
    stats.textContent=s.nodeCount+' nodes · '+s.edgeCount+' edges · '+s.taskCount+' tasks'+
      (s.truncatedTasks?' (+'+s.truncatedTasks+' not shown)':'')+
      (s.fileCoverage?' · file paths on '+s.fileCoverage.withPath+'/'+s.fileCoverage.toolEvents+' tool events':'');
    renderLegend(d.nodes||[]);
    startGraphSim(d.nodes||[],d.edges||[]);
  }catch(e){stats.textContent='Error: '+e.message}
}

function renderLegend(nodes){
  const counts={};for(const n of nodes)counts[n.kind]=(counts[n.kind]||0)+1;
  document.getElementById('g-legend').innerHTML=Object.keys(counts).sort().map(k=>
    '<div><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:'+G_COLORS[k]+';margin-right:6px"></span>'+k+' ('+counts[k]+')</div>').join('');
}

function startGraphSim(nodes,edges){
  const canvas=document.getElementById('g-canvas');
  const dpr=window.devicePixelRatio||1;
  const w=canvas.clientWidth||800,h=canvas.clientHeight||500;
  canvas.width=w*dpr;canvas.height=h*dpr;
  const ctx=canvas.getContext('2d');ctx.setTransform(dpr,0,0,dpr,0,0);
  if(graphSim)cancelAnimationFrame(graphSim.raf);

  const byId=new Map();
  nodes.forEach((n,i)=>{
    // Deterministic seeding — a golden-angle spiral, not Math.random(), so a
    // reload of the same slice settles into the same picture and the layout is
    // comparable between refreshes.
    const a=i*2.399963,rad=6*Math.sqrt(i);
    n.x=w/2+rad*Math.cos(a);n.y=h/2+rad*Math.sin(a);n.vx=0;n.vy=0;
    n.r=Math.min(14,3+Math.sqrt(n.degree||1)*1.6);
    byId.set(n.id,n);
  });
  const links=edges.map(e=>({s:byId.get(e.from),t:byId.get(e.to),kind:e.kind,w:e.weight||1}))
                   .filter(l=>l.s&&l.t);

  const view={x:0,y:0,k:1};let drag=null,hover=null;
  canvas.onmousedown=(ev)=>{drag={x:ev.clientX,y:ev.clientY,vx:view.x,vy:view.y};canvas.style.cursor='grabbing'};
  window.addEventListener('mouseup',()=>{drag=null;canvas.style.cursor='grab'});
  canvas.onmousemove=(ev)=>{
    const rect=canvas.getBoundingClientRect();
    if(drag){view.x=drag.vx+(ev.clientX-drag.x);view.y=drag.vy+(ev.clientY-drag.y);return}
    const mx=(ev.clientX-rect.left-view.x)/view.k,my=(ev.clientY-rect.top-view.y)/view.k;
    hover=null;let best=1e9;
    for(const n of nodes){const dx=n.x-mx,dy=n.y-my,d2=dx*dx+dy*dy;if(d2<Math.max(64,n.r*n.r*4)&&d2<best){best=d2;hover=n}}
    const tip=document.getElementById('g-tip');
    if(hover){
      const meta=Object.entries(hover.meta||{}).filter(([,v])=>v!=null&&v!=='').map(([k,v])=>k+': '+v).join(' · ');
      tip.style.display='block';tip.style.left=(ev.clientX-rect.left+12)+'px';tip.style.top=(ev.clientY-rect.top+12)+'px';
      tip.innerHTML='<b style="color:'+G_COLORS[hover.kind]+'">'+esc(hover.kind)+'</b> '+esc(hover.label)+
        '<div style="color:var(--dim);margin-top:3px">degree '+(hover.degree||0)+(meta?' · '+esc(meta):'')+'</div>';
    } else tip.style.display='none';
  };
  canvas.onwheel=(ev)=>{ev.preventDefault();const f=ev.deltaY<0?1.1:0.9;view.k=Math.max(0.2,Math.min(4,view.k*f))};
  canvas.onclick=()=>{if(hover&&hover.kind==='task'){showTabById('tasks');selectTask(hover.id.slice(5))}};

  // Barnes-Hut would be overkill: the slice is capped at a few hundred nodes,
  // so an O(n²) repulsion pass stays well inside a frame budget.
  // Repulsion and rest length scale with node count: constants tuned on a
  // 30-node slice collapse into an unreadable ball at 300, and the whole point
  // of the view is that the hub structure is visible.
  const repel=900+nodes.length*14;
  const linkLen=50+Math.min(60,nodes.length*0.25);
  let alpha=1;
  function step(){
    if(alpha>0.005){
      for(let i=0;i<nodes.length;i++){
        const a=nodes[i];
        for(let j=i+1;j<nodes.length;j++){
          const b=nodes[j];let dx=b.x-a.x,dy=b.y-a.y;let d2=dx*dx+dy*dy;
          if(d2<0.01){dx=(i-j)*0.1;dy=0.1;d2=0.02}
          if(d2>250000)continue;
          const f=repel/d2,d=Math.sqrt(d2);
          const fx=f*dx/d,fy=f*dy/d;
          a.vx-=fx;a.vy-=fy;b.vx+=fx;b.vy+=fy;
        }
      }
      for(const l of links){
        const dx=l.t.x-l.s.x,dy=l.t.y-l.s.y,d=Math.sqrt(dx*dx+dy*dy)||0.01;
        const f=(d-linkLen)*0.02;
        const fx=f*dx/d,fy=f*dy/d;
        l.s.vx+=fx;l.s.vy+=fy;l.t.vx-=fx;l.t.vy-=fy;
      }
      for(const n of nodes){
        n.vx+=(w/2-n.x)*0.002;n.vy+=(h/2-n.y)*0.002;   // gravity keeps it on screen
        n.x+=(n.vx*=0.82)*alpha;n.y+=(n.vy*=0.82)*alpha;
      }
      alpha*=0.985;
    }
    ctx.setTransform(dpr,0,0,dpr,0,0);
    ctx.clearRect(0,0,w,h);
    ctx.save();ctx.translate(view.x,view.y);ctx.scale(view.k,view.k);
    for(const l of links){
      ctx.strokeStyle=G_EDGE[l.kind]||'rgba(148,163,184,0.25)';
      ctx.lineWidth=l.kind==='continues'?2:Math.min(3,0.6+Math.log2(l.w));
      ctx.beginPath();ctx.moveTo(l.s.x,l.s.y);ctx.lineTo(l.t.x,l.t.y);ctx.stroke();
    }
    for(const n of nodes){
      ctx.fillStyle=G_COLORS[n.kind]||G_COLORS.file;
      ctx.globalAlpha=hover&&hover!==n?0.55:1;
      ctx.beginPath();ctx.arc(n.x,n.y,n.r,0,6.2832);ctx.fill();
      // Label only what carries the structure, else the canvas is unreadable.
      if(n.r>7||n===hover){
        ctx.globalAlpha=1;ctx.fillStyle=cssTok('--ui-tty-text');ctx.font='10px ui-monospace,monospace';
        ctx.fillText(String(n.label||'').slice(0,26),n.x+n.r+3,n.y+3);
      }
      ctx.globalAlpha=1;
    }
    ctx.restore();
    graphSim.raf=requestAnimationFrame(step);
  }
  graphSim={raf:0};step();
}
/* showTab() reads the clicked element off the global event; switching tabs
   from code needs the button, so find it rather than fake an event. */
function showTabById(n){
  const btn=[...document.querySelectorAll('.tab')].find(b=>b.getAttribute('onclick')==="showTab('"+n+"')");
  if(btn)btn.click();
}

function matchesNativeTaskTarget(task,index,startedAt){return task.taskIndex===index&&task.startedAt===startedAt}
const nativeTarget=new URLSearchParams(location.search);
if(nativeTarget.get('session')&&/^[0-9]+$/.test(nativeTarget.get('taskIndex')||'')&&/^[0-9]+$/.test(nativeTarget.get('startedAt')||'')){
  workSession=nativeTarget.get('session');workTargetTaskIndex=Number(nativeTarget.get('taskIndex'));workTargetStartedAt=Number(nativeTarget.get('startedAt'));
}
loadWork(0);loadActivity();loadRuns();loadRecommend();loadScorecard();loadCategories();
setInterval(loadRuns,15000);setInterval(loadRecommend,30000);setInterval(loadScorecard,30000);setInterval(loadCategories,30000);
// Tasks/Work refresh only while their tab is up — the query is server-paged and
// there is no reason to run it against the store every 15s in the background.
setInterval(()=>{if(document.getElementById('panel-tasks').classList.contains('visible'))loadTasks(taskOffset)},15000);
setInterval(()=>{if(document.getElementById('panel-activity').classList.contains('visible'))loadActivity()},15000);
setInterval(()=>{if(document.getElementById('panel-work').classList.contains('visible'))loadWork(workOffset)},15000);
</script>
</body>
</html>`;
}
