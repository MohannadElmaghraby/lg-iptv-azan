/**
 * LG webOS 4.0 D-Pad + Magic Remote Spatial Navigation & Key Codes
 */

export const WEBOS_KEYS = {
  LEFT: 37,
  UP: 38,
  RIGHT: 39,
  DOWN: 40,
  OK: 13,
  BACK: 461,
  ESCAPE: 27,
  BACKSPACE: 8,
  PLAY: 415,
  PAUSE: 19,
  STOP: 413,
  REWIND: 412,
  FAST_FORWARD: 417,
  MEDIA_PLAY_PAUSE: 179,
  SPACE: 32,
  CH_UP: 427,
  CH_DOWN: 428,
  PAGE_UP: 33,
  PAGE_DOWN: 34,
};

export function isTextEntryElement(el) {
  if (!el || !el.tagName) return false;
  const tag = el.tagName.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const t = (el.type || 'text').toLowerCase();
    return t !== 'button' && t !== 'checkbox' && t !== 'radio' && t !== 'file' && t !== 'submit';
  }
  return false;
}

function isElementVisible(el) {
  if (!el || el.disabled) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  return true;
}

export function getFocusableElements(scopeRoot) {
  const root = scopeRoot || document;
  const nodes = root.querySelectorAll('[data-focusable="true"]');
  const list = [];
  for (let i = 0; i < nodes.length; i += 1) {
    if (isElementVisible(nodes[i])) {
      list.push(nodes[i]);
    }
  }
  return list;
}

function findScrollableParent(el) {
  let node = el && el.parentElement;
  while (node && node !== document.body && node !== document.documentElement) {
    try {
      const style = window.getComputedStyle(node);
      const oy = style && style.overflowY;
      if ((oy === 'auto' || oy === 'scroll') && node.scrollHeight > node.clientHeight + 2) {
        return node;
      }
    } catch (e) { /* ignore */ }
    node = node.parentElement;
  }
  return null;
}

function findVerticalListAncestor(el) {
  let node = el && el.parentElement;
  while (node && node !== document.body) {
    if (node.getAttribute && node.getAttribute('data-vertical-list') === 'true') {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}

/**
 * Chromium 53-safe nearest-edge scroll:
 * Does NOT scroll at all while the focused element is already visible inside its scroll
 * container; once focus reaches/passes the bottom or top edge, scrolls just enough to
 * reveal the next item cleanly.
 */
export function scrollElementIntoViewNearest(el, container, pad) {
  if (!el || !container) return;
  const margin = typeof pad === 'number' ? pad : 16;
  const elRect = el.getBoundingClientRect();
  const cRect = container.getBoundingClientRect();

  if (elRect.bottom > cRect.bottom - margin) {
    container.scrollTop += elRect.bottom - (cRect.bottom - margin);
  } else if (elRect.top < cRect.top + margin) {
    container.scrollTop -= (cRect.top + margin) - elRect.top;
  }
}

export function focusElement(el) {
  if (!el || typeof el.focus !== 'function') return;
  const scrollParent = findScrollableParent(el);
  const prevTop = scrollParent ? scrollParent.scrollTop : 0;

  try {
    el.focus({ preventScroll: true });
  } catch (e) {
    el.focus();
  }

  // Chromium 53 ignores preventScroll and jumps scrollTop during focus(); restore & scroll nearest-edge
  if (scrollParent) {
    scrollParent.scrollTop = prevTop;
    scrollElementIntoViewNearest(el, scrollParent, 16);
  }
}

/**
 * Spatial direction finder using center-to-center distance with directional alignment bias,
 * plus exact sequential stepping inside [data-vertical-list="true"] containers.
 */
export function findNextFocusable(currentEl, direction, scopeRoot) {
  const candidates = getFocusableElements(scopeRoot);
  if (candidates.length === 0) return null;
  if (!currentEl || candidates.indexOf(currentEl) === -1) {
    return candidates[0];
  }

  // Exact sequential row-by-row Up/Down inside vertical sidebar lists
  if (direction === 'up' || direction === 'down') {
    const vList = findVerticalListAncestor(currentEl);
    if (vList) {
      const listItems = getFocusableElements(vList);
      const idx = listItems.indexOf(currentEl);
      if (idx !== -1) {
        if (direction === 'down') {
          return idx < listItems.length - 1 ? listItems[idx + 1] : null;
        }
        if (direction === 'up' && idx > 0) {
          return listItems[idx - 1];
        }
        // When at top item (idx === 0) and pressing Up, fall through to spatial nav for top controls
      }
    }
  }

  const curRect = currentEl.getBoundingClientRect();
  const cx = curRect.left + curRect.width / 2;
  const cy = curRect.top + curRect.height / 2;

  let best = null;
  let bestScore = Infinity;

  for (let i = 0; i < candidates.length; i += 1) {
    const el = candidates[i];
    if (el === currentEl) continue;

    const r = el.getBoundingClientRect();
    const tx = r.left + r.width / 2;
    const ty = r.top + r.height / 2;
    const dx = tx - cx;
    const dy = ty - cy;

    let valid = false;
    let primaryDist = 0;
    let crossDist = 0;

    if (direction === 'left' && dx < -4) {
      valid = true;
      primaryDist = -dx;
      crossDist = Math.abs(dy);
    } else if (direction === 'right' && dx > 4) {
      valid = true;
      primaryDist = dx;
      crossDist = Math.abs(dy);
    } else if (direction === 'up' && dy < -4) {
      valid = true;
      primaryDist = -dy;
      crossDist = Math.abs(dx);
    } else if (direction === 'down' && dy > 4) {
      valid = true;
      primaryDist = dy;
      crossDist = Math.abs(dx);
    }

    if (!valid) continue;

    // Weight cross-axis heavily so rows/columns navigate predictably on TV grids
    const score = primaryDist + crossDist * 2.4;
    if (score < bestScore) {
      bestScore = score;
      best = el;
    }
  }

  return best;
}

export function moveSpatialFocus(direction, scopeRoot) {
  const active = document.activeElement;
  const next = findNextFocusable(active, direction, scopeRoot);
  if (next) {
    focusElement(next);
    return true;
  }
  return false;
}
