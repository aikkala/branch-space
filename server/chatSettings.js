// Settings → Chats and Console and What chat Claude may open: how many closed chats are kept and listed, how many closed Console tabs are kept, how many days unused make a chat "old" (for the
// "Close … older than …" and "Delete … older than …" buttons in the chat's "Earlier chats" list), and the sites chat Claude may open with WebFetch. Kept for the whole
// app, in every project, in chat-settings.json in the app's state folder (like models.json, see models.js).

import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR } from './projects.js';
import { DEFAULT_WEB_SITES, MAX_WEB_SITES, readSites, siteAsk } from './chatGuard.js';

// (`webSites`: the sites chat Claude may open with WebFetch, each with its subdomains; see chatGuard.js.)
export const CHAT_SETTINGS_DEFAULTS = { keepClosed: 50, keepClosedTabs: 40, oldDays: 1, webSites: [...DEFAULT_WEB_SITES], showReplyDetails: false };
export const CHAT_SETTINGS_LIMITS = { keepClosed: { min: 5, max: 1000 }, keepClosedTabs: { min: 5, max: 1000 }, oldDays: { min: 1, max: 365 } };
export const DAY_MS = 24 * 60 * 60 * 1000;

const FILE = 'chat-settings.json';

/** A whole number within the setting's limits, or null when `value` isn't one. */
function wholeIn(value, { min, max }) {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < min || n > max) return null;
  return n;
}

/** The settings with anything missing or out of range replaced by its default. */
export function cleanChatSettings(raw) {
  const out = {};
  for (const [key, limits] of Object.entries(CHAT_SETTINGS_LIMITS)) {
    out[key] = wholeIn(raw && typeof raw === 'object' ? raw[key] : null, limits) ?? CHAT_SETTINGS_DEFAULTS[key];
  }
  // (A list saved once is kept as it is, even empty: then chat Claude opens no web pages.)
  const sites = raw && typeof raw === 'object' && Array.isArray(raw.webSites) ? readSites(raw.webSites).sites : null;
  out.webSites = sites ?? [...DEFAULT_WEB_SITES];
  // (`showReplyDetails`: whether chat replies show their "Details" toggle; only a real true turns it on.)
  out.showReplyDetails = !!raw && typeof raw === 'object' && raw.showReplyDetails === true;
  return out;
}

/** The saved settings (the defaults where nothing was chosen). */
export function readChatSettings(stateDir = STATE_DIR) {
  try {
    return cleanChatSettings(JSON.parse(fs.readFileSync(path.join(stateDir, FILE), 'utf8')));
  } catch {
    return cleanChatSettings(null);
  }
}

/** Change some settings (`changes` like { oldDays: 3 }); a value out of range is refused. Returns them all. */
export function saveChatSettings(stateDir = STATE_DIR, changes = {}) {
  const current = readChatSettings(stateDir);
  for (const [key, value] of Object.entries(changes ?? {})) {
    if (key === 'webSites') {
      // (An array or text with one site per line; null puts the default list back.)
      if (value == null) {
        current.webSites = [...DEFAULT_WEB_SITES];
        continue;
      }
      const { sites, problems } = readSites(value);
      if (problems.length) throw new Error(`Not a site: ${problems.slice(0, 3).join(', ')}. Give hosts such as github.com, one per line, or * for any site.`);
      if ((Array.isArray(value) ? value.length : String(value).split(/[\s,]+/).filter(Boolean).length) > MAX_WEB_SITES) throw new Error(`At most ${MAX_WEB_SITES} sites can be allowed.`);
      current.webSites = sites;
      continue;
    }
    if (key === 'showReplyDetails') {
      if (typeof value !== 'boolean') throw new Error('Show reply details must be on or off');
      current.showReplyDetails = value;
      continue;
    }
    const limits = CHAT_SETTINGS_LIMITS[key];
    if (!limits) continue;
    const n = wholeIn(value, limits);
    if (n == null) {
      throw new Error(key === 'keepClosed'
        ? `Earlier chats to keep must be a whole number from ${limits.min} to ${limits.max}`
        : key === 'keepClosedTabs'
          ? `Closed Console tabs to keep must be a whole number from ${limits.min} to ${limits.max}`
          : `The number of days must be a whole number from ${limits.min} to ${limits.max}`);
    }
    current[key] = n;
  }
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, FILE), JSON.stringify(current, null, 2));
  return current;
}

/**
 * Add one site chat Claude asked to open (an ```open-site card's "Allow", see Chats.allowOpenSite) to Settings → What
 * chat Claude may open, checked again first as the card was (siteAsk): returns { status: 'added' | 'already', site,
 * holder?, settings }, or throws in words for the person when it can't be added.
 */
export function addWebSite(stateDir = STATE_DIR, raw = '') {
  const current = readChatSettings(stateDir);
  const ask = siteAsk(raw, current.webSites);
  if (ask.status === 'refused') throw new Error(ask.problem);
  if (ask.status === 'already') return { status: 'already', site: ask.site, ...(ask.holder ? { holder: ask.holder } : {}), settings: current };
  return { status: 'added', site: ask.site, settings: saveChatSettings(stateDir, { webSites: [...current.webSites, ask.site] }) };
}

/** "a day", "3 days": how the buttons say the age that makes a chat old. */
export function daysText(days) {
  return days === 1 ? 'a day' : `${days} days`;
}

/**
 * The app-wide routes for Settings → Chats and Console: GET gives the settings, their limits and defaults; POST
 * { settings: { keepClosed, keepClosedTabs, oldDays, webSites, showReplyDetails } } changes some of them, after which `onChange(settings)` is called (to trim
 * every open project's closed chats and Console tabs and tell their pages).
 */
export function chatSettingsRouter(stateDir = STATE_DIR, { onChange = () => {} } = {}) {
  const router = express.Router();
  router.use(express.json());
  const state = (settings = readChatSettings(stateDir)) => ({ settings, limits: { ...CHAT_SETTINGS_LIMITS, webSites: { max: MAX_WEB_SITES } }, defaults: CHAT_SETTINGS_DEFAULTS });
  router.get('/', (_req, res) => res.json(state()));
  router.post('/', (req, res) => {
    let settings;
    try {
      settings = saveChatSettings(stateDir, req.body?.settings);
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
    try {
      onChange(settings);
    } catch {
      /* the settings are saved; the projects pick them up next time */
    }
    res.json(state(settings));
  });
  return router;
}
