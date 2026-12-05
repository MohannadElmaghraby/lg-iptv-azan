import { describe, it, expect } from 'vitest';
import { getSourceCacheKey, loadCachedCatalog } from '../utils/catalogCache.js';

describe('catalogCache v3 zero-lag cache', () => {
  it('generates consistent source cache keys across trailing slashes and accounts', () => {
    const k1 = getSourceCacheKey({
      mode: 'xtream',
      xtream: { serverUrl: 'http://a.com/', username: 'u1', password: 'p1' },
    });
    const k2 = getSourceCacheKey({
      mode: 'xtream',
      xtream: { serverUrl: 'http://a.com', username: 'u1', password: 'p1' },
    });
    const k3 = getSourceCacheKey({
      mode: 'xtream',
      xtream: { serverUrl: 'http://b.com', username: 'u2', password: 'p2' },
    });
    expect(k1).toBe(k2);
    expect(k1).not.toBe(k3);
  });

  it('cleans up leftover v2 localStorage catalog keys on load so localStorage stays tiny', async () => {
    window.localStorage.setItem('asyadtv_ls_cat_v2_meta', '{"v":2}');
    window.localStorage.setItem('asyadtv_ls_cat_v2_movies', '{"rows":"abc"}');
    window.localStorage.setItem('asyadtv_source_config_v1', '{"mode":"xtream"}');

    await loadCachedCatalog({});

    expect(window.localStorage.getItem('asyadtv_ls_cat_v2_meta')).toBeNull();
    expect(window.localStorage.getItem('asyadtv_ls_cat_v2_movies')).toBeNull();
    // Must NEVER touch real user config
    expect(window.localStorage.getItem('asyadtv_source_config_v1')).toBe('{"mode":"xtream"}');
  });
});
