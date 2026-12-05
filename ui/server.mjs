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
      id: a.id,
      label: a.label,
      device: a.device,
      status: a.status,
      error: a.error,
      lastAt: a.lastAt,
      nextFreeAt: a.nextFreeAt,
      totals: a.totals || null,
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
        id: a.id || randomUUID(),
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
      id: a.id,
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
  pushLog(text, /\bechec|\béchec|erreur|invalide|refus|impossible|abandon/i.test(text) ? "error" : "info");
};
console.error = (...args) => {
  const text = args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ");
  pushLog(text, "error");
};

const bot = await import(pathToFileURL(path.join(ROOT, "kyara-bot.mjs")).href);

/* ------------------------------- Boucle ----------------------------- */

let loopToken = 0;
const RUN_TIMEOUT = 12 * 60_000;

function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`delai depasse (${label})`)), ms);
    promise.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); }
    );
  });
}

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
    const wait = await withTimeout(bot.runOnce(), RUN_TIMEOUT, acc.label);
    acc.snapshot = bot.getSnapshot();
    acc.status = "ok";
    acc.lastAt = Date.now();
    const nf = acc.snapshot && acc.snapshot.nextFreeAt ? Date.parse(acc.snapshot.nextFreeAt) : 0;
    acc.nextFreeAt = nf > Date.now() ? nf : null;
    // Cumul depuis le demarrage du serveur : la derniere passe seule affiche 0
    // quand aucun pack n'etait disponible, ce qui donne l'impression d'un bug.
    const lr = (acc.snapshot && acc.snapshot.lastRun) || {};
    const tot = acc.totals || (acc.totals = { boosters: 0, cards: 0, news: 0, passes: 0 });
    tot.boosters += Number(lr.boosters || 0);
    tot.cards += Number(lr.cards || 0);
    tot.news += Number(lr.news || 0);
    tot.passes += 1;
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
  const list = state.accounts.slice();
  try {
    for (let i = 0; i < list.length; i++) {
      if (token !== loopToken) break; // arret demande : on ne lance pas le compte suivant
      await runAccount(list[i], i);
      if (i < list.length - 1) await sleep(8000 + Math.random() * 12000);
    }
  } catch (e) {
    pushLog("Passe interrompue : " + ((e && e.message) || e), "error");
  } finally {
    state.busy = false;
    state.currentIndex = null;
    state.phase = state.running ? "waiting" : "idle";
    if (state.running && !state.nextAt) scheduleNext();
    broadcastState();
  }
}

function scheduleNext() {
  const jitter = Math.round((Math.random() - 0.5) * 90_000);
  state.nextAt = Date.now() + state.cycleMinutes * 60_000 + jitter;
}

async function loop() {
  const token = ++loopToken;
  while (state.running && token === loopToken) {
    if (state.busy) { await sleep(1000); continue; }
    if (state.nextAt && Date.now() < state.nextAt) {
      await sleep(Math.min(1000, Math.max(50, state.nextAt - Date.now())));
      continue;
    }
    state.nextAt = null;
    await runPass(token);
    if (!state.running || token !== loopToken) break;
    if (!state.nextAt) scheduleNext();
    state.phase = "waiting";
    broadcastState();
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
      pushLog("Arret : la passe s'arrete apres le compte en cours.", "info");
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
      broadcastState();
      runAccount(acc, index)
        .catch((e) => pushLog("Passe interrompue : " + ((e && e.message) || e), "error"))
        .finally(() => {
          state.busy = false;
          state.currentIndex = null;
          if (state.running && !state.nextAt) scheduleNext();
          state.phase = state.running ? "waiting" : "idle";
          broadcastState();
        });
      return json(res, 202, publicState());
    }
    runPass(loopToken);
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
    // On identifie un compte par son id (stable) et non par sa position : supprimer
    // une ligne au milieu ne doit pas decaler les tokens des suivantes.
    const next = [];
    for (const [i, a] of incoming.entries()) {
      const prev = a.id ? previous.find((p) => p.id === String(a.id)) : (previous[i] && !a.id ? previous[i] : null);
      const token = String(a.token || "").trim() || (prev && prev.token) || "";
      if (!token) continue; // ligne vide (compte ajoute sans token) : ignoree
      next.push({
        id: (prev && prev.id) || randomUUID(),
        label: String(a.label || (prev && prev.label) || `compte-${i + 1}`).trim().slice(0, 40),
        token,
        device: (a.device && String(a.device)) || (prev && prev.device) || randomUUID(),
      });
    }
    if (state.busy) return json(res, 409, { error: "passe en cours, reessaie dans un instant" });
    try {
      writeAccounts(next);
    } catch (e) {
      return json(res, 500, { error: `ecriture impossible: ${e.message}` });
    }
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

server.on("error", (e) => {
  if (e.code === "EADDRINUSE") {
    origError(`Port ${PORT} deja utilise : ferme l'autre fenetre du serveur ou lance "set PORT=8788 && node ui/server.mjs".`);
    process.exit(1);
  }
  origError("Erreur serveur: " + ((e && e.message) || e));
  process.exit(1);
});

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
