// STEEL MEN: Crew - test profile generator (block C42, a development tool, not part of the game). Builds one or two test pilots
// (level cap, every part of the faction from the catalog, every mission done, credits, every cosmetic item) and turns them into the
// profile transfer code of block C34 WITHOUT achievements (encodeTransfer of src/core/ProfileTransfer.js). Before the code is shown
// it is decoded again and checked like the game checks a pasted code (decodeTransfer + previewTransferData after setPilotFactions),
// and the game's start repair (ensureStarted) must not change any pilot. Nothing is saved until "Použít v tomto prohlížeči".
// A selftest runs at the end of the page (read only). Page texts are Czech on purpose (dev tool like the other dev/* pages).
// Open dev/test-profile.html through the local server (port 8090).
import { COSMETIC_LIMITS, PART_SECTIONS, PILOT_LIMITS, PROFILE_TRANSFER, PROGRESS_DEFAULTS, PROGRESS_LIMITS } from '../src/config.js';
import { applyTransferData, cleanPilotName, previewTransferData, setPilotFactions } from '../src/core/Profile.js';
import { decodeTransfer, encodeTransfer } from '../src/core/ProfileTransfer.js';
import { loadLoadoutData } from '../src/loadout/data.js';
import { partsFor } from '../src/loadout/catalog.js';
import { ensureStarted } from '../src/loadout/progress.js';
import { levelFromXp, xpForLevel } from '../src/progression/progression.js';
import { addPoint, freePoints, spentPoints } from '../src/progression/skills.js';   // [C16] skill points of the test pilot
import { loadCosmeticCatalog } from '../src/cosmetics/data.js';

// ---------------------------------------------------------------------------------------------------------------- defaults

/** Default options of the form (bold in docs/blocks/C42.md) */
const DEFAULT_PILOT_COUNT = 1;
const DEFAULT_PILOT_NAMES = Object.freeze(['Tester', 'Tester 2']);
const DEFAULT_CREDITS = 100_000;
const DEFAULT_DEFENSE_BEST_WAVE = 0;
const DEFAULT_LEVEL_MODE = 'max';        // 'max' | 'custom'
const DEFAULT_ALL_PARTS = true;
const DEFAULT_ALL_MISSIONS = true;
const DEFAULT_ALL_COSMETICS = true;
/**
 * [C16] Skill points: 'none' = nothing spent (every point free, for testing the Skills screen), 'spread' = one point at a time
 * into each skill in data order until the points run out, 'fill' = skill after skill to its maxRank in data order
 */
const DEFAULT_SKILLS_MODE = 'none';
const SKILLS_MODES = Object.freeze(['none', 'spread', 'fill']);
/** A mission record of a "completed" mission */
const DONE_MISSION_RECORD = Object.freeze({ done: true, plays: 1, wins: 1, bestSeconds: 0 });
/** Data keys that must never be in the test code */
const FORBIDDEN_KEYS = Object.freeze(['achievements']);
const MAX_PILOTS = PILOT_LIMITS.slots;

// ---------------------------------------------------------------------------------------------------------------- helpers

const $ = (id) => document.getElementById(id);
const clone = (v) => structuredClone(v);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isInt = (v) => Number.isInteger(v);
const fmt = (n) => Number(n).toLocaleString('cs-CZ');

/** A new, not yet started progress (the shape cleanProgress of Profile.js makes) of the faction */
function newProgress(faction) {
  return { ...clone(PROGRESS_DEFAULTS), faction, defense: { bestWave: 0 } };
}

/** Every part a pilot of the faction can see in the workshop (shared + exclusive, every section) */
function factionPartIds(catalog, faction) {
  return PART_SECTIONS.flatMap((section) => partsFor(catalog, faction, section).map((p) => p.id));
}

/** The highest tier the missions give (their unlockTier), at least the start tier */
function maxMissionTier(ctx) {
  const tiers = ctx.missions.map((m) => m.unlockTier).filter(Number.isFinite);
  return clamp(Math.max(ctx.catalog.config.start.tier, ...tiers), 1, PROGRESS_LIMITS.maxTier);
}

/**
 * [C16] Skill points of a pilot of `level` as the game's rules give them (addPoint: free points, maxRank, requires), so the game
 * keeps them unchanged. mode: SKILLS_MODES. -> { skillId: rank }
 */
function skillsFor(progression, level, mode) {
  let skills = {};
  const list = progression.skills ?? [];
  if (mode === 'spread') {
    for (let added = true; added;) {
      added = false;
      for (const def of list) {
        const r = addPoint(progression, level, skills, def.id);
        if (r.ok) { skills = r.skills; added = true; }
      }
    }
  } else if (mode === 'fill') {
    for (const def of list) {
      for (let r = addPoint(progression, level, skills, def.id); r.ok; r = addPoint(progression, level, skills, def.id)) skills = r.skills;
    }
  }
  return skills;
}

// ---------------------------------------------------------------------------------------------------------------- build

/**
 * One pilot as Profile.js stores it: { name, faction, xp, skills, progress }. Start kit first (ensureStarted), then the options.
 * @returns {{ pilot: object, warnings: string[] }}
 */
function buildPilot(spec, opts, ctx) {
  const { catalog, missions, progression } = ctx;
  const warnings = [];
  const f = spec.faction;
  const progress = newProgress(f);
  ensureStarted(progress, catalog, f);
  if (opts.allParts) {
    for (const id of factionPartIds(catalog, f)) if (!progress.owned.includes(id)) progress.owned.push(id);
    if (progress.owned.length > PROGRESS_LIMITS.maxOwned) {
      warnings.push(`${spec.name}: ${progress.owned.length} dílů, uloží se jen ${PROGRESS_LIMITS.maxOwned} (PROGRESS_LIMITS.maxOwned)`);
      progress.owned = progress.owned.slice(0, PROGRESS_LIMITS.maxOwned);
    }
  }
  if (opts.allMissions) {
    const list = missions.slice(0, PROGRESS_LIMITS.maxMissions);
    if (list.length < missions.length) warnings.push(`misí je ${missions.length}, uloží se jen ${list.length} (PROGRESS_LIMITS.maxMissions)`);
    for (const m of list) progress.missions[m.id] = { ...DONE_MISSION_RECORD };
    progress.tier = Math.max(progress.tier, maxMissionTier(ctx));
  }
  progress.credits = opts.credits;
  progress.defense.bestWave = opts.defenseWave;
  ensureStarted(progress, catalog, f);   // keeps the start loadout valid (no change expected)
  const level = opts.level === 'max' ? progression.levels.maxLevel : opts.level;
  const skills = skillsFor(progression, level, opts.skills ?? DEFAULT_SKILLS_MODE);   // [C16]
  return { pilot: { name: spec.name, faction: f, xp: xpForLevel(progression, level), skills, progress }, warnings };
}

/**
 * The transfer data { pilots, cosmetics } (no achievements) of the options.
 * @returns {{ data: object, warnings: string[] }}
 */
function buildData(opts, ctx) {
  const warnings = [];
  const slots = Array.from({ length: MAX_PILOTS }, () => null);
  opts.pilots.forEach((spec, i) => {
    const r = buildPilot(spec, opts, ctx);
    slots[i] = r.pilot;
    warnings.push(...r.warnings);
  });
  const allCosmetics = ctx.cosmetics.list.map((it) => it.id);
  if (opts.allCosmetics && allCosmetics.length > COSMETIC_LIMITS.maxOwned) {
    warnings.push(`kosmetiky je ${allCosmetics.length}, uloží se jen ${COSMETIC_LIMITS.maxOwned} (COSMETIC_LIMITS.maxOwned)`);
  }
  const owned = opts.allCosmetics ? allCosmetics.slice(0, COSMETIC_LIMITS.maxOwned) : [];
  return { data: { pilots: { active: 0, slots }, cosmetics: { owned } }, warnings };
}

// ---------------------------------------------------------------------------------------------------------------- verify

/**
 * Checks a code the way the game takes it (Settings -> Profile -> Načíst): decodeTransfer, the same data came back, no forbidden
 * key, previewTransferData accepts it (setPilotFactions was called with the catalog), and the start repair of the hangar
 * (ensureStarted) changes no pilot. -> { ok: true, decoded, summary } | { ok: false, error }
 */
async function verifyCode(code, data, ctx) {
  if (code.length > PROFILE_TRANSFER.maxInputLength) return { ok: false, error: `kód je delší než maxInputLength (${code.length})` };
  const decoded = await decodeTransfer(code);
  if (!decoded.ok) return { ok: false, error: `decodeTransfer odmítl kód: ${decoded.error}` };
  const bad = FORBIDDEN_KEYS.filter((k) => Object.hasOwn(decoded.data, k));
  if (bad.length > 0) return { ok: false, error: `kód obsahuje klíč ${bad.join(', ')}` };
  if (!sameJson(decoded.data, data)) return { ok: false, error: 'data po dekódování nejsou stejná jako sestavená' };
  const preview = previewTransferData(decoded.data, { savedAt: decoded.savedAt });
  if (!preview.ok) return { ok: false, error: `previewTransferData: ${preview.error} (hra by kód odmítla, čištění dat by něco změnilo)` };
  for (const pilot of decoded.data.pilots.slots) {
    if (!pilot) continue;
    const p = clone(pilot.progress);
    if (ensureStarted(p, ctx.catalog, pilot.faction)) return { ok: false, error: `${pilot.name}: hra by po startu upravila postup (ensureStarted)` };
  }
  return { ok: true, decoded, summary: preview.summary };
}

/** Builds, encodes and verifies -> { ok, code, data, decoded, summary, warnings } | { ok: false, error, warnings } */
async function makeCode(opts, ctx, { compress = true } = {}) {
  const { data, warnings } = buildData(opts, ctx);
  const code = await encodeTransfer(data, { compress });
  const v = await verifyCode(code, data, ctx);
  return v.ok ? { ok: true, code, data, decoded: v.decoded, summary: v.summary, warnings } : { ok: false, error: v.error, warnings };
}

// ---------------------------------------------------------------------------------------------------------------- data

let ctx = null;   // { catalog, missions, progression, cosmetics }

/** The data the hangar uses, loaded WITHOUT ensureHangarData (that one saves the progress of the active pilot) */
async function loadContext() {
  const d = await loadLoadoutData();
  const cosmetics = await loadCosmeticCatalog({ factionIds: d.catalog.factionIds });
  // like Settings -> Profile -> Načíst: from now on a pilot of an unknown faction is refused by previewTransferData
  setPilotFactions(d.catalog.factionIds, d.catalog.config.start.faction);
  return { catalog: d.catalog, missions: d.missions, progression: d.progression, cosmetics, problems: d.problems };
}

/** The default options (selftest) */
function defaultOptions(c, { pilotCount = DEFAULT_PILOT_COUNT, factions = null } = {}) {
  const first = c.catalog.factionIds[0];
  return {
    pilots: Array.from({ length: pilotCount }, (_, i) => ({ name: DEFAULT_PILOT_NAMES[i], faction: factions?.[i] ?? first })),
    level: 'max',
    allParts: DEFAULT_ALL_PARTS,
    allMissions: DEFAULT_ALL_MISSIONS,
    credits: Math.min(DEFAULT_CREDITS, PROGRESS_LIMITS.maxCredits),
    allCosmetics: DEFAULT_ALL_COSMETICS,
    defenseWave: DEFAULT_DEFENSE_BEST_WAVE,
    skills: DEFAULT_SKILLS_MODE,   // [C16]
  };
}

// ---------------------------------------------------------------------------------------------------------------- form

const radio = (name) => document.querySelector(`input[name="${name}"]:checked`)?.value;
const setRadio = (name, value) => { const el = document.querySelector(`input[name="${name}"][value="${value}"]`); if (el) el.checked = true; };

function fillForm(c) {
  const maxLevel = c.progression.levels.maxLevel;
  $('max-level').textContent = String(maxLevel);
  $('level').max = String(maxLevel);
  $('level').value = String(maxLevel);
  $('credits').max = String(PROGRESS_LIMITS.maxCredits);
  $('credits').value = String(Math.min(DEFAULT_CREDITS, PROGRESS_LIMITS.maxCredits));
  $('defense-wave').max = String(PROGRESS_LIMITS.maxCount);
  $('defense-wave').value = String(DEFAULT_DEFENSE_BEST_WAVE);
  $('pilot-count').value = String(DEFAULT_PILOT_COUNT);
  setRadio('level', DEFAULT_LEVEL_MODE);
  setRadio('parts', DEFAULT_ALL_PARTS ? 'all' : 'start');
  setRadio('missions', DEFAULT_ALL_MISSIONS ? 'all' : 'none');
  setRadio('cosmetics', DEFAULT_ALL_COSMETICS ? 'all' : 'none');
  setRadio('skills', DEFAULT_SKILLS_MODE);   // [C16]
  for (let i = 0; i < MAX_PILOTS; i++) {
    $(`name-${i}`).value = DEFAULT_PILOT_NAMES[i] ?? '';
    const sel = $(`faction-${i}`);
    sel.innerHTML = '';
    for (const id of c.catalog.factionIds) {
      const o = document.createElement('option');
      o.value = id;
      o.textContent = `${c.catalog.factions[id].name} (${id})`;
      sel.appendChild(o);
    }
    sel.value = c.catalog.factionIds[0];
  }
  showPilotRows();
}

function showPilotRows() {
  const n = Number($('pilot-count').value);
  for (const row of document.querySelectorAll('.pilot-row')) row.hidden = Number(row.dataset.pilot) >= n;
}

/** A whole number from an input within lo..hi, or null */
function readInt(id, lo, hi) {
  const raw = $(id).value.trim();
  if (!/^\d+$/.test(raw)) return null;
  const v = Number(raw);
  return isInt(v) && v >= lo && v <= hi ? v : null;
}

/** The options of the form -> { opts } | { error } */
function readForm(c) {
  const n = clamp(Number($('pilot-count').value) || 1, 1, MAX_PILOTS);
  const pilots = [];
  for (let i = 0; i < n; i++) {
    const name = cleanPilotName($(`name-${i}`).value);
    if (!name) return { error: `Pilot ${i + 1}: neplatné jméno (${PILOT_LIMITS.nameMin}–${PILOT_LIMITS.nameMax} písmen, číslic, mezer, - a _).` };
    const faction = $(`faction-${i}`).value;
    if (!c.catalog.factions[faction]) return { error: `Pilot ${i + 1}: neznámá frakce.` };
    pilots.push({ name, faction });
  }
  const maxLevel = c.progression.levels.maxLevel;
  let level = 'max';
  if (radio('level') === 'custom') {
    level = readInt('level', 1, maxLevel);
    if (level === null) return { error: `Úroveň musí být celé číslo 1–${maxLevel}.` };
  }
  const credits = readInt('credits', 0, PROGRESS_LIMITS.maxCredits);
  if (credits === null) return { error: `Kredity musí být celé číslo 0–${fmt(PROGRESS_LIMITS.maxCredits)}.` };
  const defenseWave = readInt('defense-wave', 0, PROGRESS_LIMITS.maxCount);
  if (defenseWave === null) return { error: `Rekord vlny musí být celé číslo 0–${fmt(PROGRESS_LIMITS.maxCount)}.` };
  return {
    opts: {
      pilots, level, credits, defenseWave,
      allParts: radio('parts') === 'all',
      allMissions: radio('missions') === 'all',
      allCosmetics: radio('cosmetics') === 'all',
      skills: SKILLS_MODES.includes(radio('skills')) ? radio('skills') : DEFAULT_SKILLS_MODE,   // [C16]
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------- output

let current = null;   // the last verified result of makeCode
let generation = 0;   // a newer form change makes older async results stale

function setStatus(text, kind = 'muted') {
  const el = $('status');
  el.textContent = text;
  el.className = kind;
}

function clearOutput() {
  current = null;
  $('code').value = '';
  $('length').textContent = '';
  $('summary').innerHTML = '';
  $('copy').disabled = true;
  $('apply').disabled = true;
  $('copy-msg').textContent = '';
}

function addLine(list, text, kind = '') {
  const li = document.createElement('li');
  li.textContent = text;
  if (kind) li.className = kind;
  list.appendChild(li);
}

function showResult(r) {
  const list = $('summary');
  list.innerHTML = '';
  for (const s of r.summary.pilots) {
    const pilot = r.data.pilots.slots[s.slot];
    const lv = levelFromXp(ctx.progression, s.xp);
    const all = factionPartIds(ctx.catalog, s.faction).length;
    const done = Object.values(pilot.progress.missions).filter((m) => m.done).length;
    addLine(list, `${s.name} – frakce ${ctx.catalog.factions[s.faction]?.name ?? s.faction} (${s.faction}), úroveň ${lv.level}${lv.maxed ? ' (max)' : ''}, `
      + `${fmt(s.xp)} XP, díly ${pilot.progress.owned.length} (frakce má ${all}), kredity ${fmt(s.credits)}, mise ${done}/${ctx.missions.length}, `
      + `stupeň dílů ${pilot.progress.tier}, rekord vlny ${pilot.progress.defense.bestWave}, `
      + `dovednosti ${spentPoints(ctx.progression, pilot.skills)} b. (volné ${freePoints(ctx.progression, lv.level, pilot.skills)})${s.active ? ', aktivní' : ''}`);
  }
  addLine(list, `Kosmetika: ${r.summary.cosmetics} ks (katalog má ${ctx.cosmetics.list.length}). Úspěchy: v kódu nejsou.`);
  for (const w of r.warnings) addLine(list, `Upozornění: ${w}`, 'bad');
  $('code').value = r.code;
  $('length').textContent = `Délka kódu: ${fmt(r.code.length)} znaků (${r.decoded.encoding === 'deflate' ? 'komprimovaný' : 'nekomprimovaný'})`;
  $('copy').disabled = false;
  $('apply').disabled = false;
}

async function regenerate() {
  if (!ctx) return;
  const id = ++generation;
  clearOutput();
  $('apply-msg').textContent = '';
  const f = readForm(ctx);
  if (f.error) { setStatus(f.error, 'bad'); return; }
  setStatus('Sestavuji a ověřuji kód…');
  let r;
  try {
    r = await makeCode(f.opts, ctx);
  } catch (err) {
    r = { ok: false, error: String(err?.message ?? err), warnings: [] };
  }
  if (id !== generation) return;   // the form changed meanwhile
  if (!r.ok) { setStatus(`Kód nevznikl: ${r.error}`, 'bad'); return; }
  current = r;
  setStatus('Kód ověřen: hra ho přijme beze změny (decodeTransfer + previewTransferData + ensureStarted).', 'ok');
  showResult(r);
}

async function copyCode() {
  if (!current) return;
  const msg = $('copy-msg');
  try {
    await navigator.clipboard.writeText(current.code);
    msg.textContent = 'Kód je ve schránce.';
    msg.className = 'ok';
  } catch {
    const ta = $('code');
    ta.focus();
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    msg.textContent = ok ? 'Kód je ve schránce.' : 'Kopírování se nepovedlo. Kód je označený, zkopíruj ho ručně (Ctrl+C).';
    msg.className = ok ? 'ok' : 'bad';
  }
}

async function applyHere() {
  if (!current) return;
  const r = current;
  const names = r.summary.pilots.map((s) => s.name).join(', ');
  const ok = confirm(`Nahradit piloty a kosmetiku v TOMTO prohlížeči zkušebním profilem (${names})?\n\n`
    + 'Hra pak zpětně odemkne úspěchy ze stavu profilu a ty se už nezamknou ani po „Vrátit předchozí postup“. '
    + 'Na hlavním profilu raději použij jiný prohlížeč nebo anonymní okno.');
  if (!ok) return;
  const out = $('apply-msg');
  const decoded = await decodeTransfer(r.code);   // exactly what Settings -> Profile -> Načíst does with the text
  if (r !== current) return;
  const done = decoded.ok && previewTransferData(decoded.data).ok && applyTransferData(decoded.data);
  out.innerHTML = '';
  const p = document.createElement('p');
  if (done) {
    p.className = 'ok';
    p.append('Zkušební profil je v tomto prohlížeči. ');
    const a = document.createElement('a');
    a.href = '../index.html';
    a.textContent = 'Zpět do hry';
    p.append(a);
  } else {
    p.className = 'bad';
    p.textContent = decoded.ok
      ? 'Import se nepovedl (hra data odmítla, nebo úložiště prohlížeče zápis nepovolilo). Nic se nezměnilo.'
      : `Import se nepovedl: ${decoded.error}. Nic se nezměnilo.`;
  }
  out.appendChild(p);
}

// ---------------------------------------------------------------------------------------------------------------- selftest

/** Read-only checks of the default code (and of every faction, two pilots, plain encoding). Prints SELFTEST OK or the errors. */
async function selftest(c) {
  const lines = [];
  const errors = [];
  const check = (ok, label) => { lines.push(`${ok ? 'OK  ' : 'CHYBA'} ${label}`); if (!ok) errors.push(label); };
  try {
    const opts = defaultOptions(c);
    const r = await makeCode(opts, c);
    check(r.ok, `výchozí kód projde decodeTransfer + previewTransferData${r.ok ? '' : ` (${r.error})`}`);
    if (r.ok) {
      lines.push(`INFO délka výchozího kódu: ${r.code.length} znaků (${r.decoded.encoding})`);
      const d = r.decoded.data;
      const pilot = d.pilots.slots[0];
      const maxLevel = c.progression.levels.maxLevel;
      const lv = levelFromXp(c.progression, pilot?.xp ?? 0);
      check(!!pilot && d.pilots.slots.filter(Boolean).length === DEFAULT_PILOT_COUNT, `${DEFAULT_PILOT_COUNT} pilot ve slotu 0`);
      check(pilot?.name === DEFAULT_PILOT_NAMES[0] && pilot?.faction === c.catalog.factionIds[0], 'jméno a první frakce');
      check(lv.level === maxLevel && lv.maxed && pilot.xp === xpForLevel(c.progression, maxLevel), `maximální úroveň ${maxLevel} (XP ${pilot?.xp})`);
      const need = factionPartIds(c.catalog, pilot.faction);
      const missing = need.filter((id) => !pilot.progress.owned.includes(id));
      check(missing.length === 0, `všechny díly frakce (${need.length})${missing.length ? `, chybí ${missing.join(', ')}` : ''}`);
      check(pilot.progress.owned.every((id) => c.catalog.parts[id]), 'žádný neznámý díl');
      check(c.missions.every((m) => pilot.progress.missions[m.id]?.done === true), `všechny mise splněné (${c.missions.length})`);
      check(pilot.progress.tier === maxMissionTier(c), `stupeň dílů ${pilot.progress.tier} = nejvyšší z misí`);
      check(pilot.progress.credits === opts.credits, `kredity ${opts.credits}`);
      check(pilot.progress.defense.bestWave === DEFAULT_DEFENSE_BEST_WAVE, 'rekord vlny Obrany');
      check(sameJson(pilot.skills, {}), 'skills: {} (výchozí: všechny body volné)');
      check(!Object.hasOwn(d, 'achievements') && sameJson(Object.keys(d).sort(), ['cosmetics', 'pilots']), 'data jen { pilots, cosmetics }, bez achievements');
      const cos = Math.min(c.cosmetics.list.length, COSMETIC_LIMITS.maxOwned);
      check(d.cosmetics.owned.length === cos, `všechna kosmetika (${cos})`);
    }
    for (const f of c.catalog.factionIds) {
      const rf = await makeCode(defaultOptions(c, { factions: [f] }), c);
      check(rf.ok, `frakce ${f}: kód projde${rf.ok ? '' : ` (${rf.error})`}`);
    }
    const two = await makeCode(defaultOptions(c, { pilotCount: MAX_PILOTS, factions: c.catalog.factionIds.slice().reverse() }), c);
    check(two.ok && two.decoded.data.pilots.slots.every(Boolean), `${MAX_PILOTS} piloti: kód projde${two.ok ? '' : ` (${two.error})`}`);
    if (two.ok) lines.push(`INFO délka kódu se 2 piloty: ${two.code.length} znaků`);
    const plain = await makeCode(opts, c, { compress: false });
    check(plain.ok && plain.decoded.encoding === 'plain', `nekomprimovaný kód (SMC1p) projde${plain.ok ? `, ${plain.code.length} znaků` : ` (${plain.error})`}`);
    const none = await makeCode({ ...opts, allParts: false, allMissions: false, allCosmetics: false, level: 1 }, c);
    check(none.ok, `startovní sada, nic splněno, úroveň 1: kód projde${none.ok ? '' : ` (${none.error})`}`);
    // [C16] skill points: spent within the game's rules, the game keeps them (previewTransferData in makeCode)
    const maxLv = c.progression.levels.maxLevel;
    const capacity = (c.progression.skills ?? []).reduce((n, s) => n + s.maxRank, 0);
    const budget = Math.min(maxLv - 1, capacity);
    for (const mode of ['spread', 'fill']) {
      const rs = await makeCode({ ...opts, skills: mode }, c);
      const sk = rs.ok ? rs.decoded.data.pilots.slots[0].skills : {};
      check(rs.ok && spentPoints(c.progression, sk) === budget && freePoints(c.progression, maxLv, sk) === maxLv - 1 - budget,
        `dovednosti „${mode}“: utraceno ${spentPoints(c.progression, sk)} = ${budget} bodů, kód projde${rs.ok ? '' : ` (${rs.error})`}`);
    }
    const spread = skillsFor(c.progression, maxLv, 'spread');
    const ranks = Object.values(spread);
    check(ranks.length === Math.min((c.progression.skills ?? []).length, budget) && Math.max(...ranks) - Math.min(...ranks) <= 1,
      `„spread“ rozdělí body rovnoměrně (${JSON.stringify(spread)})`);
    const low = await makeCode({ ...opts, level: 1, skills: 'fill' }, c);
    check(low.ok && sameJson(low.decoded.data.pilots.slots[0].skills, {}), 'úroveň 1 + „fill“: žádný bod (level − 1 = 0)');
  } catch (err) {
    check(false, `výjimka: ${err?.stack ?? err}`);
  }
  lines.push(errors.length === 0 ? 'SELFTEST OK' : `SELFTEST: ${errors.length} chyb`);
  const el = $('selftest');
  el.textContent = lines.join('\n');
  el.className = errors.length === 0 ? 'ok' : 'bad';
  return errors.length === 0;
}

// ---------------------------------------------------------------------------------------------------------------- start

async function start() {
  try {
    ctx = await loadContext();
  } catch (err) {
    setStatus(`Data se nenačetla: ${err?.message ?? err}. Otevři stránku přes lokální server (port 8090).`, 'bad');
    $('selftest').textContent = 'SELFTEST: data se nenačetla';
    $('selftest').className = 'bad';
    return;
  }
  if (ctx.problems.length > 0) console.warn('[crew test-profile] data problems', ctx.problems);
  fillForm(ctx);
  $('form').addEventListener('input', regenerate);
  $('form').addEventListener('change', (e) => { if (e.target.id === 'pilot-count') showPilotRows(); regenerate(); });
  $('copy').addEventListener('click', copyCode);
  $('apply').addEventListener('click', applyHere);
  await regenerate();
  await selftest(ctx);
}

window.steelMenCrew = { ...(window.steelMenCrew ?? {}), testProfile: { makeCode, buildData, selftest: () => ctx && selftest(ctx) } };
start();
