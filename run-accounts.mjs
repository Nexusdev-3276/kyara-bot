/* ============================================================================
 * Kyara - mode multi-comptes
 * ----------------------------------------------------------------------------
 * Ouvre les packs gratuits sur tous les comptes de accounts.json,
 * puis recommence toutes les 30 minutes (le 1er passage est immediat).
 *
 *   node run-accounts.mjs              -> boucle infinie, 30 min par cycle
 *   node run-accounts.mjs --once       -> une seule passe sur tous les comptes
 *   CYCLE_MINUTES=15 node run-accounts.mjs
 * ==========================================================================*/

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { setAccount, runOnce, getSnapshot } from "./kyara-bot.mjs";

const ONCE = process.argv.includes("--once");
const CYCLE_MINUTES = Math.max(5, Number(process.env.CYCLE_MINUTES || 30));
const CYCLE_MS = CYCLE_MINUTES * 60 * 1000;
const PAUSE_BETWEEN_ACCOUNTS = [15000, 30000]; // ms, pause entre deux comptes
const JITTER_MS = 45000; // +/- aleatoire sur le cycle pour ne pas etre trop regulier

const ACCOUNTS_FILE =
  process.env.ACCOUNTS_FILE ||
  fileURLToPath(new URL("./accounts.json", import.meta.url));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = () => new Date().toISOString().replace("T", " ").slice(0, 19);
const log = (...a) => console.log(`[${stamp()}] [multi]`, ...a);
const rnd = ([min, max]) => min + Math.random() * (max - min);

function loadAccounts() {
  if (!existsSync(ACCOUNTS_FILE)) {
    console.error(`Fichier comptes introuvable: ${ACCOUNTS_FILE}`);
    process.exit(1);
  }

  let raw;
  try {
    raw = JSON.parse(readFileSync(ACCOUNTS_FILE, "utf8").replace(/^\uFEFF/, ""));
  } catch (e) {
    console.error(`accounts.json illisible: ${e.message}`);
    process.exit(1);
  }

  const list = Array.isArray(raw) ? raw : (raw && raw.accounts) || [];
  if (!Array.isArray(list) || !list.length) {
    console.error("accounts.json ne contient aucun compte.");
    process.exit(1);
  }

  const accounts = [];
  let changed = false;

  list.forEach((entry, i) => {
    const e = entry || {};
    const token = String(e.token || e.KYARA_TOKEN || "").trim();
    if (!token) {
      log(`Compte #${i + 1} ignore: pas de token.`);
      return;
    }
    const label = String(e.label || e.name || `compte-${i + 1}`);
    let device = String(e.device || e.deviceId || "").trim();
    if (!device) {
      device = randomUUID();
      e.device = device;
      changed = true;
    }
    accounts.push({ label, token, device });
  });

  if (changed) {
    const out = Array.isArray(raw) ? raw : { ...raw, accounts: raw.accounts };
    writeFileSync(ACCOUNTS_FILE, JSON.stringify(out, null, 2) + "\n");
    log("Device id manquant: genere et enregistre dans accounts.json.");
  }

  return accounts;
}

async function runAccount(acc, index, total) {
  log(`--- ${acc.label} (${index + 1}/${total}) ---`);
  const t0 = Date.now();

  try {
    setAccount({ token: acc.token, label: acc.label, device: acc.device });
    await runOnce();

    const s = getSnapshot();
    const secs = Math.round((Date.now() - t0) / 1000);
    log(
      `${acc.label}: OK en ${secs}s - chakra ${s.chakra ?? "?"}, packs gratuits ${s.freePacks ?? "?"}`
    );
    return { ok: true };
  } catch (e) {
    const status = e && e.status;
    if (status === 401 || status === 403) {
      log(`${acc.label}: token refuse (${status}) - token expire ou invalide.`);
    } else if (status === 429) {
      log(`${acc.label}: rate limit (429), on passe au compte suivant.`);
    } else {
      log(`${acc.label}: erreur ${status || ""} ${e.message}`);
    }
    return { ok: false, status };
  }
}

async function main() {
  const accounts = loadAccounts();
  log(
    `${accounts.length} compte(s) charge(s), cycle de ${CYCLE_MINUTES} min` +
      `${ONCE ? ", une seule passe" : ""}.`
  );

  for (let cycle = 1; ; cycle++) {
    const startedAt = Date.now();
    log(`=== Passe ${cycle} : ${accounts.length} compte(s) ===`);

    let ok = 0;
    for (let i = 0; i < accounts.length; i++) {
      const res = await runAccount(accounts[i], i, accounts.length);
      if (res.ok) ok++;
      if (i < accounts.length - 1) await sleep(rnd(PAUSE_BETWEEN_ACCOUNTS));
    }
    log(`Passe ${cycle} terminee: ${ok}/${accounts.length} compte(s) OK.`);

    if (ONCE) break;

    const elapsed = Date.now() - startedAt;
    const wait = Math.max(0, CYCLE_MS - elapsed) + Math.random() * JITTER_MS;
    log(
      `Prochaine passe a ${new Date(Date.now() + wait).toLocaleTimeString("fr-FR")} (~${Math.round(
        wait / 60000
      )} min).`
    );
    await sleep(wait);
  }
}

process.on("SIGINT", () => {
  log("Arret demande (Ctrl+C).");
  process.exit(0);
});

main().catch((e) => {
  console.error("Fatal:", (e && e.message) || e);
  process.exit(1);
});
