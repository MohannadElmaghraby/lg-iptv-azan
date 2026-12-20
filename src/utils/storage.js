import { isProtectedKey, mirrorKeyToVault, deleteKeyFromVault } from './userDataVault.js';

const PREFIX = 'asyadtv_';

export function readStorage(key, fallback) {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return fallback;
    }
    const raw = window.localStorage.getItem(PREFIX + key);
    if (raw === null || raw === undefined) {
      return fallback;
    }
    return JSON.parse(raw);
  } catch (e) {
    return fallback;
  }
}

export function writeStorage(key, value) {
  let ok = false;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(PREFIX + key, JSON.stringify(value));
      ok = true;
    }
  } catch (e) {
    ok = false;
  }
  if (isProtectedKey(key)) {
    mirrorKeyToVault(key, value);
  }
  return ok;
}

export function removeStorage(key) {
  let ok = false;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.removeItem(PREFIX + key);
      ok = true;
    }
  } catch (e) {
    ok = false;
  }
  if (isProtectedKey(key)) {
    deleteKeyFromVault(key);
  }
  return ok;
}
