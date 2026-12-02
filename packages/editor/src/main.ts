import { Stage } from './stage';
import { initWorkspace, loadWorkspaceXml, getWorkspaceXml } from './workspace';

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;

// ---------- config / auth ----------
const params = new URLSearchParams(location.search);
let token = params.get('token') ?? localStorage.getItem('smcp_token') ?? '';
if (!token) {
  token = prompt('ScratchMCP server token:') ?? '';
  if (token) localStorage.setItem('smcp_token', token);
}
const proto = location.protocol === 'https:' ? 'wss' : 'ws';
const wsUrl = `${proto}://${location.host}/ws?token=${encodeURIComponent(token)}`;

let unauthorized = false;
async function api(path: string, opts: RequestInit = {}): Promise<any> {
  const r = await fetch(path, {
    ...opts,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...(opts.headers ?? {}) }
  });
  if (r.status === 401) {
    if (!unauthorized) { unauthorized = true; localStorage.removeItem('smcp_token'); location.reload(); }
    throw new Error('unauthorized');
  }
  return r.json();
}
const callTool = (tool: string, args: any = {}) => api('/api/call', { method: 'POST', body: JSON.stringify({ tool, args }) });

// ---------- state ----------
let revision = -1;
let projectDoc: any = null;
let currentSprite = 'Sprite1';
let ws: WebSocket | null = null;
let stage: Stage;
let lastSentXml = '';
let suppressUntil = 0;

const connEl = $('#conn'), connText = $('#conn-text');
function setConn(on: boolean, text?: string) {
  connEl.classList.toggle('on', on);
  connText.textContent = text ?? (on ? 'connected' : 'disconnected');
}

// ---------- panels ----------
function renderSprites() {
  const list = $('#sprite-list');
  list.innerHTML = '';
  const sprites = projectDoc?.targets ?? [];
  for (const t of sprites) {
    const li = document.createElement('li');
    li.className = t.name === currentSprite ? 'active' : '';
    li.innerHTML = `<span class="dot" style="background:${t.isStage ? '#ffab19' : '#4c97ff'}"></span><span class="lbl">${esc(t.name)}</span>`;
    li.onclick = () => selectSprite(t.name);
    list.appendChild(li);
  }
  renderCostumes();
  renderInspector();
}

function esc(s: string) { const d = document.createElement('div'); d.textContent = s; return d.innerHTML; }

function spriteTarget() {
  return (projectDoc?.targets ?? []).find((t: any) => t.name === currentSprite) ?? projectDoc?.targets?.[0];
}

function renderCostumes() {
  const t = spriteTarget();
  const box = $('#costume-list');
  box.innerHTML = '';
  const costumes = t?.costumes ?? [];
  for (const c of costumes) {
    const img = document.createElement('img');
    img.alt = c.name;
    const ref = c.md5ext ?? c.assetId ?? '';
    if (ref) img.src = `/api/asset/${ref}`;
    img.className = (c.name === t.currentCostume) ? 'active' : '';
    img.title = c.name;
    img.onclick = async () => {
      ws?.send(JSON.stringify({ type: 'client.edit', sprite: currentSprite, op: 'switch_costume', args: { costume: c.name } }));
      await refreshSoon();
    };
    box.appendChild(img);
  }
}

function renderInspector() {
  const t = spriteTarget();
  const el = $('#sprite-state');
  if (!t) { el.innerHTML = ''; return; }
  const vars = Object.entries(t.variables ?? {}).map(([id, v]: any) => `${v[0]} = ${JSON.stringify(v[1])}`).join('<br>');
  el.innerHTML = `<div><span>name</span> ${esc(t.name)}</div>
    <div><span>x</span> ${t.x ?? 0}</div><div><span>y</span> ${t.y ?? 0}</div>
    <div><span>direction</span> ${t.direction ?? 90}</div><div><span>size</span> ${t.size ?? 100}%</div>
    <div><span>costume</span> ${esc(t.currentCostume ?? '')}</div>
    <div><span>blocks</span> ${Object.keys(t.blocks ?? {}).length}</div>
    ${vars ? `<div style="margin-top:4px">${vars}</div>` : ''}`;
}

// ---------- runtime monitors ----------
async function pollRuntime() {
  try {
    const r = await callTool('get_runtime_state');
    const d = r?.structuredContent ?? r;
    const vars = $('#var-monitor');
    vars.innerHTML = '';
    const targets = d?.targets ?? d?.runtime?.targets ?? [];
    for (const t of targets) {
      for (const [id, v] of Object.entries(t.variables ?? {})) {
        const val = Array.isArray(v) ? v[1] : (v as any)?.value;
        const name = Array.isArray(v) ? v[0] : (v as any)?.name ?? id;
        const div = document.createElement('div');
        div.className = 'var';
        div.innerHTML = `<b>${esc(String(name))}</b> = ${esc(JSON.stringify(val))}`;
        vars.appendChild(div);
      }
    }
    if (!vars.children.length) vars.innerHTML = '<div class="var" style="color:var(--muted)">no variables</div>';
  } catch { /* server VM not running is fine */ }
}

async function pollHistory() {
  try {
    const r = await callTool('get_tool_history', { limit: 40 });
    const d = r?.structuredContent ?? r;
    const log = $('#tool-history');
    log.innerHTML = '';
    for (const h of (Array.isArray(d) ? d : [])) {
      const e = document.createElement('div');
      e.className = `entry ${h.ok ? 'ok' : 'err'}`;
      e.innerHTML = `<span class="t">${new Date(h.at).toLocaleTimeString()}</span> ${esc(h.tool)} ${h.ms}ms`;
      log.appendChild(e);
    }
    log.scrollTop = log.scrollHeight;
  } catch { /* */ }
}

function aiLog(msg: string, cls = '') {
  const log = $('#ai-log');
  const e = document.createElement('div');
  e.className = `entry ${cls}`;
  e.textContent = `[${new Date().toLocaleTimeString()}] ${msg}`;
  log.appendChild(e);
  log.scrollTop = log.scrollHeight;
}

// ---------- sync ----------
async function refreshProject(force = false) {
  try {
    const r = await api('/api/project');
    if (r.revision === revision && !force) return;
    revision = r.revision;
    projectDoc = r.doc;
    renderSprites();
    await stage.loadProject(projectDoc);
    await loadSpriteBlocks(currentSprite);
    aiLog(`project synced (rev ${revision})`);
  } catch (e) {
    console.error(e);
  }
}

async function loadSpriteBlocks(name: string) {
  try {
    const r = await fetch(`/api/blocks_xml?sprite=${encodeURIComponent(name)}`, {
      headers: { authorization: `Bearer ${token}` }
    });
    if (!r.ok) return;
    const xml = await r.text();
    suppressUntil = Date.now() + 800;
    loadWorkspaceXml(xml);
  } catch (e) { console.error(e); }
}

async function selectSprite(name: string) {
  currentSprite = name;
  renderSprites();
  await loadSpriteBlocks(name);
}

function connectWs() {
  ws = new WebSocket(wsUrl);
  ws.onopen = () => { setConn(true); aiLog('websocket connected'); refreshProject(true); };
  ws.onclose = () => { setConn(false); setTimeout(connectWs, 2000); };
  ws.onerror = () => setConn(false);
  ws.onmessage = async (ev) => {
    let msg: any;
    try { msg = JSON.parse(ev.data); } catch { return; }
    if (msg.type === 'project.changed') {
      aiLog(`AI edit → rev ${msg.revision}`);
      refreshProject();
    } else if (msg.type === 'request.capture') {
      const img = stage.capture();
      ws?.send(JSON.stringify({ type: 'client.capture_result', id: msg.id, image: img }));
    } else if (msg.type === 'ack' || msg.type === 'error') {
      if (msg.type === 'error') aiLog(`edit rejected: ${msg.error ?? JSON.stringify(msg.result)}`, 'err');
      else aiLog('human edit applied');
      refreshProject(true);
    }
  };
}

// ---------- workspace change -> server ----------
function initBlockSync() {
  initWorkspace($('#workspace'), {
    onChange: (xml) => {
      if (Date.now() < suppressUntil) return;
      if (xml === lastSentXml) return;
      lastSentXml = xml;
      ws?.send(JSON.stringify({
        type: 'client.edit', sprite: currentSprite,
        op: 'replace_blocks', args: { xml }
      }));
      aiLog(`blocks updated on ${currentSprite}`);
    }
  });
}

// ---------- buttons ----------
$('#btn-run').onclick = async () => {
  stage.greenFlag();
  ws?.send(JSON.stringify({ type: 'client.edit', sprite: currentSprite, op: 'run', args: {} }));
  aiLog('run');
};
$('#btn-stop').onclick = async () => {
  stage.stop();
  ws?.send(JSON.stringify({ type: 'client.edit', sprite: currentSprite, op: 'stop', args: {} }));
  aiLog('stop');
};
$('#btn-undo').onclick = async () => { await callTool('undo'); aiLog('undo'); refreshProject(true); };
$('#btn-redo').onclick = async () => { await callTool('redo'); aiLog('redo'); refreshProject(true); };
$('#btn-theme').onclick = () => {
  const cur = document.documentElement.getAttribute('data-theme') ?? 'dark';
  document.documentElement.setAttribute('data-theme', cur === 'dark' ? 'light' : 'dark');
};
document.querySelectorAll('.tab').forEach(tab => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
    document.querySelectorAll('.pane').forEach(p => p.classList.remove('active'));
    tab.classList.add('active');
    $(`#${tab.getAttribute('data-tab')}-pane`).classList.add('active');
  });
});

// ---------- boot ----------
async function boot() {
  stage = new Stage($('#stage') as HTMLCanvasElement, token);
  initBlockSync();
  connectWs();
  setInterval(pollRuntime, 1000);
  setInterval(pollHistory, 2500);
  aiLog('editor started');
}
boot();
