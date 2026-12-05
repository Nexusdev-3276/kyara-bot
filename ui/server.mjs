/* ============================================================================
 * Kyara Farm — interface locale (PC) pour lancer le farm automatique.
 * ----------------------------------------------------------------------------
 * Serveur HTTP local (aucune dependance) : sert l'UI, pilote la boucle
 * multi-comptes et pousse les logs en direct (SSE).
 *
 *   npm run ui          -> http://127.0.0.1:8787
 *   node ui/server.mjs --open
 * ==========================================================================*/

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const ACCOUNTS_FILE = path.join(ROOT, "accounts.json");
const SETTINGS_FILE = path.join(ROOT, ".ui-settings.json");
const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "127.0.0.1";

/* ------------------------------- Etat ------------------------------- */

const state = {
  running: false,
  busy: false,
  phase: "idle",
  cycleMinutes: 30,
  daily: true,
  arcade: true,
  nextAt: null,
  lastPassAt: null,
  pass: 0,
  currentIndex: null,
  accounts: [],
  startedAt: Date.now(),
};

// Modes de jeu proposes dans l'interface. Chacun combine les briques du bot
// (la boucle ouvre toujours les packs gratuits, c'est la base inoffensive).
const MODES = {
  complet: { daily: true, arcade: true, label: "Complet" },
  "main-du-jour": { daily: true, arcade: false, label: "Packs + main du jour" },
  arcade: { daily: false, arcade: true, label: "Packs + arcade" },
  packs: { daily: false, arcade: false, label: "Packs seuls" },
};

// Les reglages (cycle + mode) survivent a un redemarrage du serveur.
function loadSettings() {
  try {
    const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, "utf8"));
    if (Number.isFinite(raw.cycleMinutes)) state.cycleMinutes = Math.max(1, Math.min(720, Math.round(raw.cycleMinutes)));
    if (typeof raw.daily === "boolean") state.daily = raw.daily;
    if (typeof raw.arcade === "boolean") state.arcade = raw.arcade;
  } catch {}
}

function saveSettings() {
  try {
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify({ cycleMinutes: state.cycleMinutes, daily: state.daily, arcade: state.arcade }, null, 2));
  } catch {}
}

function currentMode() {
  if (state.daily && state.arcade) return "complet";
  if (state.daily) return "main-du-jour";
  if (state.arcade) return "arcade";
  return "packs";
}

const logs = [];
const MAX_LOGS = 600;
const clients = new Set();

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function pushLog(text, kind = "info") {
  const line = { at: Date.now(), text: String(text), kind };
  logs.push(line);
  if (logs.length > MAX_LOGS) logs.shift();
  broadcast("log", line);
}

function broadcast(type, data) {
  const payload = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) {
    try { res.write(payload); } catch { clients.delete(res); }
  }
}

function publicState() {
  return {
    running: state.running,
    busy: state.busy,
    phase: state.phase,
    cycleMinutes: state.cycleMinutes,
    daily: state.daily,
    arcade: state.arcade,
    mode: currentMode(),
    modes: Object.entries(MODES).map(([id, m]) => ({ id, label: m.label })),
    nextAt: state.nextAt,
    lastPassAt: state.lastPassAt,
    pass: state.pass,
    currentIndex: state.currentIndex,
    serverTime: Date.now(),
    accounts: state.accounts.map((a) => ({
      label: a.label,
      device: a.device,
      status: a.status,
      error: a.error,
      lastAt: a.lastAt,
      nextFreeAt: a.nextFreeAt,
      snapshot: a.snapshot,
    })),
  };
}

function broadcastState() {
  broadcast("state", publicState());
}

/* ------------------------------ Comptes ----------------------------- */

function readAccounts() {
  try {
    const raw = JSON.parse(fs.readFileSync(ACCOUNTS_FILE, "utf8"));
    const list = Array.isArray(raw) ? raw : raw.accounts || [];
    return list
      .filter((a) => a && a.token)
      .map((a, i) => ({
        label: a.label || `compte-${i + 1}`,
        token: String(a.token),
        device: a.device || randomUUID(),
        status: "attente",
        error: null,
        lastAt: null,
        nextFreeAt: null,
        snapshot: null,
      }));
  } catch {
    return [];
  }
}

function writeAccounts(list) {
  const payload = {
    accounts: list.map((a) => ({
      label: a.label,
      token: a.token,
      device: a.device || randomUUID(),
    })),
  };
  fs.writeFileSync(ACCOUNTS_FILE, JSON.stringify(payload, null, 2) + "\n", "utf8");
}

/* ------------------------------ Le bot ------------------------------ */

const origLog = console.log.bind(console);
const origError = console.error.bind(console);
console.log = (...args) => {
  const text = args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ");
  pushLog(text, text.includes("chec") || /erreur|invalide|refus/i.test(text) ? "error" : "info");
};
console.error = (...args) => {
  const text = args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ");
  pushLog(text, "error");
};

const bot = await import(pathToFileURL(path.join(ROOT, "kyara-bot.mjs")).href);

/* ------------------------------- Boucle ----------------------------- */

let loopToken = 0;

function applySettingsToBot() {
  bot.setFeatures({ daily: state.daily, arcade: state.arcade });
}

async function runAccount(acc, index) {
  state.currentIndex = index;
  acc.status = "en cours";
  acc.error = null;
  broadcastState();
  try {
    bot.setAccount({ token: acc.token, label: acc.label, device: acc.device });
    const wait = await bot.runOnce();
    acc.snapshot = bot.getSnapshot();
    acc.status = "ok";
    acc.lastAt = Date.now();
    const nf = acc.snapshot && acc.snapshot.nextFreeAt ? Date.parse(acc.snapshot.nextFreeAt) : 0;
    acc.nextFreeAt = nf > Date.now() ? nf : null;
    return { ok: true, wait };
  } catch (e) {
    acc.status = "erreur";
    acc.error = String((e && e.message) || e);
    acc.lastAt = Date.now();
    pushLog(`[${acc.label}] erreur: ${acc.error}`, "error");
    return { ok: false, error: acc.error };
  } finally {
    state.currentIndex = null;
    broadcastState();
  }
}

async function runPass(token = loopToken) {
  if (state.busy) return;
  state.busy = true;
  state.pass += 1;
  state.lastPassAt = Date.now();
  state.nextAt = null;
  state.phase = "running";
  broadcastState();
  pushLog(`Passe ${state.pass} : ${state.accounts.length} compte(s)`, "info");
  for (let i = 0; i < state.accounts.length; i++) {
    if (state.running && token !== loopToken) break;
    const acc = state.accounts[i];
    await runAccount(acc, i);
    if (i < state.accounts.length - 1) await sleep(8000 + Math.random() * 12000);
  }
  state.busy = false;
  state.phase = state.running ? "waiting" : "idle";
  broadcastState();
}

function scheduleNext() {
  const jitter = Math.round((Math.random() - 0.5) * 90_000);
  state.nextAt = Date.now() + state.cycleMinutes * 60_000 + jitter;
}

async function loop() {
  const token = ++loopToken;
  while (state.running && token === loopToken) {
    await runPass(token);
    if (!state.running || token !== loopToken) break;
    scheduleNext();
    state.phase = "waiting";
    broadcastState();
    while (state.running && token === loopToken && state.nextAt && Date.now() < state.nextAt) {
      await sleep(Math.min(1000, state.nextAt - Date.now()));
    }
  }
  if (token === loopToken) {
    state.phase = "idle";
    state.nextAt = null;
    broadcastState();
  }
}

/* ------------------------------- Serveur ---------------------------- */

function json(res, code, data) {
  const body = JSON.stringify(data);
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = "";
    req.on("data", (c) => { raw += c; if (raw.length > 1e6) req.destroy(); });
    req.on("end", () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); }
    });
    req.on("error", () => resolve({}));
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const p = url.pathname;

  if (p === "/" || p === "/index.html") {
    const file = path.join(HERE, "index.html");
    const html = fs.readFileSync(file, "utf8");
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    return res.end(html);
  }

  if (p === "/api/state") return json(res, 200, publicState());

  if (p === "/api/logs") return json(res, 200, logs.slice(-300));

  if (p === "/api/stream") {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    res.write(": hello\n\n");
    clients.add(res);
    res.write(`event: state\ndata: ${JSON.stringify(publicState())}\n\n`);
    for (const line of logs.slice(-200)) {
      res.write(`event: log\ndata: ${JSON.stringify(line)}\n\n`);
    }
    const ping = setInterval(() => { try { res.write(": ping\n\n"); } catch {} }, 20000);
    req.on("close", () => { clearInterval(ping); clients.delete(res); });
    return;
  }

  if (p === "/api/start" && req.method === "POST") {
    await readBody(req);
    if (!state.accounts.length) return json(res, 400, { error: "aucun compte configure" });
    if (!state.running) {
      state.running = true;
      pushLog(`Demarrage : ${state.accounts.length} compte(s), cycle de ${state.cycleMinutes} min.`, "info");
      broadcastState();
      loop();
    }
    return json(res, 200, publicState());
  }

  if (p === "/api/stop" && req.method === "POST") {
    await readBody(req);
    if (state.running) {
      state.running = false;
      loopToken += 1;
      state.nextAt = null;
      pushLog("Arret demande : la passe en cours se termine.", "info");
      broadcastState();
    }
    return json(res, 200, publicState());
  }

  if (p === "/api/run" && req.method === "POST") {
    const body = await readBody(req);
    if (state.busy) return json(res, 409, { error: "passe deja en cours" });
    const index = Number.isInteger(body.index) ? body.index : null;
    if (index !== null) {
      const acc = state.accounts[index];
      if (!acc) return json(res, 404, { error: "compte inconnu" });
      state.busy = true;
      state.phase = "running";
      state.nextAt = null;
      broadcastState();
      runAccount(acc, index).then(() => {
        state.busy = false;
        state.phase = state.running ? "waiting" : "idle";
        broadcastState();
      });
      return json(res, 202, publicState());
    }
    runPass(loopToken).then(() => {
      if (!state.running) return;
      scheduleNext();
    });
    return json(res, 202, publicState());
  }

  if (p === "/api/settings" && req.method === "POST") {
    const body = await readBody(req);
    if (Number.isFinite(body.cycleMinutes)) {
      state.cycleMinutes = Math.max(1, Math.min(720, Math.round(body.cycleMinutes)));
    }
    let modeChanged = false;
    if (typeof body.mode === "string" && MODES[body.mode]) {
      const m = MODES[body.mode];
      modeChanged = m.daily !== state.daily || m.arcade !== state.arcade;
      state.daily = m.daily;
      state.arcade = m.arcade;
    }
    if (typeof body.daily === "boolean") state.daily = body.daily;
    if (typeof body.arcade === "boolean") state.arcade = body.arcade;
    saveSettings();
    applySettingsToBot();
    if (state.running && state.nextAt) scheduleNext();
    if (modeChanged) pushLog(`Mode de jeu : ${MODES[currentMode()].label}.`, "info");
    else pushLog(`Reglages : cycle ${state.cycleMinutes} min, main du jour ${state.daily ? "on" : "off"}, arcade ${state.arcade ? "on" : "off"}.`, "info");
    broadcastState();
    return json(res, 200, publicState());
  }

  if (p === "/api/accounts" && req.method === "POST") {
    const body = await readBody(req);
    const incoming = Array.isArray(body.accounts) ? body.accounts : [];
    const previous = state.accounts;
    const next = incoming
      .map((a, i) => ({
        label: String(a.label || `compte-${i + 1}`).trim().slice(0, 40),
        // Un token vide signifie « ne change rien » pour un compte existant.
        token: String(a.token || "").trim() || (previous[i] && previous[i].token) || "",
        device: (a.device && String(a.device)) || (previous[i] && previous[i].device) || randomUUID(),
      }))
      .filter((a) => a.token);
    try {
      writeAccounts(next);
    } catch (e) {
      return json(res, 500, { error: `ecriture impossible: ${e.message}` });
    }
    if (state.busy) return json(res, 409, { error: "passe en cours, reessaie apres" });
    state.accounts = readAccounts();
    pushLog(`Comptes enregistres : ${state.accounts.length}.`, "info");
    broadcastState();
    return json(res, 200, publicState());
  }

  res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
  res.end("not found");
});

state.accounts = readAccounts();
loadSettings();
applySettingsToBot();

server.listen(PORT, HOST, () => {
  const url = `http://${HOST === "0.0.0.0" ? "127.0.0.1" : HOST}:${PORT}`;
  origLog(`Kyara Farm UI : ${url}  (${state.accounts.length} compte(s))`);
  pushLog(`Interface prete : ${url}`, "info");
  if (process.argv.includes("--open")) {
    const cmd = process.platform === "win32" ? "cmd" : process.platform === "darwin" ? "open" : "xdg-open";
    const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
    try { spawn(cmd, args, { detached: true, stdio: "ignore" }).unref(); } catch {}
  }
});
