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

function findGridNavAncestor(el) {
  let node = el && el.parentElement;
  while (node && node !== document.body) {
    if (node.getAttribute && node.getAttribute('data-grid-nav') === 'true') {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}

function detectGridColumns(cards) {
  if (!cards || cards.length <= 1) return 1;
  const firstTop = cards[0].getBoundingClientRect().top;
  const limit = Math.min(cards.length, 12);
  let cols = 1;
  for (let i = 1; i < limit; i += 1) {
    if (Math.abs(cards[i].getBoundingClientRect().top - firstTop) <= 24) {
      cols += 1;
    } else {
      break;
    }
  }
  return Math.max(1, cols);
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

  // Scroll container to nearest edge FIRST, then focus without scroll jump so scroll + highlight paint in one frame
  if (scrollParent) {
    scrollElementIntoViewNearest(el, scrollParent, 16);
  }
  const targetTop = scrollParent ? scrollParent.scrollTop : 0;

  try {
    el.focus({ preventScroll: true });
  } catch (e) {
    el.focus();
  }

  // Chromium 53 ignores preventScroll; restore exact targetTop if focus() nudged it
  if (scrollParent && scrollParent.scrollTop !== targetTop) {
    scrollParent.scrollTop = targetTop;
  }
}

function getDirectGridCards(container) {
  const nodes = container.querySelectorAll('[data-focusable="true"]');
  const list = [];
  for (let i = 0; i < nodes.length; i += 1) {
    if (!nodes[i].disabled) list.push(nodes[i]);
  }
  return list;
}

/**
 * Spatial direction finder using fast O(N_local) paths inside [data-vertical-list="true"]
 * and [data-grid-nav="true"] (zero full-page getBoundingClientRect reflows during TV scrolling!),
 * falling back to full spatial distance search for cross-section jumps.
 */
export function findNextFocusable(currentEl, direction, scopeRoot, options) {
  const isRepeat = Boolean(options && options.isRepeat);

  // FAST PATH 1: Inside vertical sidebar lists ([data-vertical-list="true"])
  if (currentEl) {
    const vList = findVerticalListAncestor(currentEl);
    if (vList) {
      if (direction === 'up' || direction === 'down') {
        const listItems = getDirectGridCards(vList);
        const idx = listItems.indexOf(currentEl);
        if (idx !== -1) {
          if (direction === 'down') {
            return idx < listItems.length - 1 ? listItems[idx + 1] : null;
          }
          if (direction === 'up' && idx > 0) {
            return listItems[idx - 1];
          }
          if (direction === 'up' && isRepeat) {
            return null;
          }
        }
      }

      if (direction === 'right') {
        const targetGrid = (scopeRoot || document).querySelector('[data-grid-nav="true"]');
        if (targetGrid) {
          const gridCards = getDirectGridCards(targetGrid);
          if (gridCards.length > 0) {
            const scrollWrap = findScrollableParent(gridCards[0]);
            const viewTop = scrollWrap ? scrollWrap.getBoundingClientRect().top : 0;
            const viewBottom = scrollWrap ? scrollWrap.getBoundingClientRect().bottom : window.innerHeight;
            for (let g = 0; g < gridCards.length; g += 1) {
              const r = gridCards[g].getBoundingClientRect();
              if (r.bottom > viewTop + 20 && r.top < viewBottom - 20) {
                return gridCards[g];
              }
            }
            return gridCards[0];
          }
        }
      }
    }

    // FAST PATH 2: Exact 2D column-aligned stepping inside Movies/Series/Live poster grids
    const grid = findGridNavAncestor(currentEl);
    if (grid) {
      const cards = getDirectGridCards(grid);
      const idx = cards.indexOf(currentEl);
      if (idx !== -1) {
        const cols = detectGridColumns(cards);
        const col = idx % cols;

        if (direction === 'down') {
          if (idx + cols < cards.length) return cards[idx + cols];
          const curRow = Math.floor(idx / cols);
          const lastRow = Math.floor((cards.length - 1) / cols);
          if (curRow < lastRow) return cards[cards.length - 1];
          return null;
        }

        if (direction === 'up') {
          if (idx - cols >= 0) return cards[idx - cols];
          if (isRepeat) {
            return null;
          }
          // Tapping UP from ANY column of Row 1 inside a category workspace (.smarters-main)
          // should move directly to header/search controls above the grid rather than jumping sideways into the sidebar.
          let mainPane = grid.parentElement;
          while (mainPane && mainPane !== document.body) {
            if (mainPane.classList && mainPane.classList.contains('smarters-main')) break;
            mainPane = mainPane.parentElement;
          }
          if (mainPane && mainPane !== document.body) {
            const curRect = currentEl.getBoundingClientRect();
            const cx = curRect.left + curRect.width / 2;
            const paneFocusables = getFocusableElements(mainPane);
            let bestHeader = null;
            let bestDist = Infinity;
            for (let h = 0; h < paneFocusables.length; h += 1) {
              const cand = paneFocusables[h];
              if (grid.contains(cand)) continue;
              const hr = cand.getBoundingClientRect();
              if (hr.bottom > curRect.top + 8) continue;
              const dist = Math.abs((hr.left + hr.width / 2) - cx) + Math.abs(curRect.top - hr.bottom) * 0.5;
              if (dist < bestDist) {
                bestDist = dist;
                bestHeader = cand;
              }
            }
            if (bestHeader) return bestHeader;
          }
        }

        if (direction === 'right') {
          if (col < cols - 1 && idx + 1 < cards.length) return cards[idx + 1];
          return null;
        }

        if (direction === 'left') {
          if (col > 0) return cards[idx - 1];
          const sidebarList = (scopeRoot || document).querySelector('[data-vertical-list="true"]');
          if (sidebarList) {
            const activeCat = sidebarList.querySelector('.smarters-cat-row.active[data-focusable="true"]');
            if (activeCat && isElementVisible(activeCat)) {
              return activeCat;
            }
            const sidebarItems = getDirectGridCards(sidebarList);
            if (sidebarItems.length > 0) return sidebarItems[0];
          }
        }
      }
    }
  }

  const candidates = getFocusableElements(scopeRoot);
  if (candidates.length === 0) return null;
  if (!currentEl || candidates.indexOf(currentEl) === -1) {
    return candidates[0];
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

export function moveSpatialFocus(direction, scopeRoot, options) {
  const active = document.activeElement;
  const next = findNextFocusable(active, direction, scopeRoot, options);
  if (next) {
    focusElement(next);
    return true;
  }
  return false;
}
