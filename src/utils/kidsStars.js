/**
 * Star sticker chart for Asser & Eyad (persisted in localStorage on the TV).
 */
import { readStorage, writeStorage } from './storage.js';

const STARS_KEY = 'kids_stars_v1';
const PLAYER_KEY = 'kids_player_v1';

export const KIDS_PLAYERS = [
  { id: 'asser', label: 'Asser', ar: 'آسر', color: '#f0c94d', svg: 'lion' },
  { id: 'eyad', label: 'Eyad', ar: 'إياد', color: '#38bdf8', svg: 'penguin' },
  { id: 'both', label: 'Asser & Eyad', ar: 'آسر وإياد', color: '#a78bfa', svg: 'star' },
];

function sanitize(n) {
  const v = Number(n);
  return isFinite(v) && v > 0 ? Math.floor(v) : 0;
}

export function readStars() {
  const raw = readStorage(STARS_KEY, null) || {};
  return { asser: sanitize(raw.asser), eyad: sanitize(raw.eyad) };
}

/** Adds stars to the active player ("both" rewards each brother). Returns new totals. */
export function addStars(playerId, amount) {
  const add = typeof amount === 'number' ? amount : 1;
  const totals = readStars();
  if (playerId === 'asser' || playerId === 'both' || !playerId) totals.asser += add;
  if (playerId === 'eyad' || playerId === 'both' || !playerId) totals.eyad += add;
  writeStorage(STARS_KEY, totals);
  return totals;
}

export function resetStars() {
  const totals = { asser: 0, eyad: 0 };
  writeStorage(STARS_KEY, totals);
  return totals;
}

export function readActivePlayer() {
  const id = readStorage(PLAYER_KEY, 'both');
  return id === 'asser' || id === 'eyad' || id === 'both' ? id : 'both';
}

export function writeActivePlayer(id) {
  writeStorage(PLAYER_KEY, id);
}

export function getPlayer(id) {
  for (let i = 0; i < KIDS_PLAYERS.length; i += 1) {
    if (KIDS_PLAYERS[i].id === id) return KIDS_PLAYERS[i];
  }
  return KIDS_PLAYERS[2];
}
