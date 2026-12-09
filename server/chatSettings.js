// Settings → Chats: how many closed chats are kept and listed, how many closed Console tabs are kept, and how many days unused make a chat "old" (for the
// "Close … older than …" and "Delete … older than …" buttons in the chat's "Earlier chats" list). Kept for the whole
// app, in every project, in chat-settings.json in the app's state folder (like models.json, see models.js).

import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { STATE_DIR } from './projects.js';

export const CHAT_SETTINGS_DEFAULTS = { keepClosed: 50, keepClosedTabs: 40, oldDays: 1 };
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
    const limits = CHAT_SETTINGS_LIMITS[key];
    if (!limits) continue;
    const n = wholeIn(value, limits);
    if (n == null) {
      throw new Error(key === 'keepClosed'
        ? `Closed chats to show must be a whole number from ${limits.min} to ${limits.max}`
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

/** "a day", "3 days": how the buttons say the age that makes a chat old. */
export function daysText(days) {
  return days === 1 ? 'a day' : `${days} days`;
}

/**
 * The app-wide routes for Settings → Chats: GET gives the settings, their limits and defaults; POST
 * { settings: { keepClosed, keepClosedTabs, oldDays } } changes some of them, after which `onChange(settings)` is called (to trim
 * every open project's closed chats and Console tabs and tell their pages).
 */
export function chatSettingsRouter(stateDir = STATE_DIR, { onChange = () => {} } = {}) {
  const router = express.Router();
  router.use(express.json());
  const state = (settings = readChatSettings(stateDir)) => ({ settings, limits: CHAT_SETTINGS_LIMITS, defaults: CHAT_SETTINGS_DEFAULTS });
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
