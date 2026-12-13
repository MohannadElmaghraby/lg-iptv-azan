import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  loadPinnedCategories,
  togglePinnedCategory,
  partitionPinnedGroups,
} from '../utils/pinnedCategories.js';
import PinnedCategoryRow, { CATEGORY_LONG_PRESS_MS } from '../components/PinnedCategoryRow.jsx';
import CategoryView from '../components/CategoryView.jsx';
import LiveTvView from '../components/LiveTvView.jsx';

describe('Pinned Categories Storage, Long-Press & Placement', () => {
  let container;
  let root;
  let origRaf;
  let origCancelRaf;

  beforeEach(() => {
    window.localStorage.clear();
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    origRaf = window.requestAnimationFrame;
    origCancelRaf = window.cancelAnimationFrame;
    window.requestAnimationFrame = (cb) => setTimeout(cb, 0);
    window.cancelAnimationFrame = (id) => clearTimeout(id);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      if (root) root.unmount();
    });
    if (container && container.parentNode) container.parentNode.removeChild(container);
    window.requestAnimationFrame = origRaf;
    window.cancelAnimationFrame = origCancelRaf;
    vi.useRealTimers();
  });

  it('persists pinned categories independently per section and partitions groups cleanly', () => {
    let livePins = loadPinnedCategories('live');
    expect(livePins).toEqual([]);

    const r1 = togglePinnedCategory(livePins, 'Sports', 'live');
    expect(r1.pinned).toBe(true);
    expect(r1.list).toEqual(['Sports']);

    const r2 = togglePinnedCategory(r1.list, 'News', 'live');
    expect(r2.pinned).toBe(true);
    expect(r2.list).toEqual(['Sports', 'News']);

    // Movies section stays completely separate from Live TV
    const m1 = togglePinnedCategory(loadPinnedCategories('movies'), 'Arabic Movies', 'movies');
    expect(m1.list).toEqual(['Arabic Movies']);
    expect(loadPinnedCategories('live')).toEqual(['Sports', 'News']);
    expect(loadPinnedCategories('series')).toEqual([]);

    // Partition preserves pin order and ignores stale categories missing from current list
    const part = partitionPinnedGroups(['Kids', 'News', 'Movies', 'Sports'], ['DeletedCat', 'Sports', 'News']);
    expect(part.pinnedGroups).toEqual(['Sports', 'News']);
    expect(part.unpinnedGroups).toEqual(['Kids', 'Movies']);

    // Unpin removes category and persists
    const r3 = togglePinnedCategory(r2.list, 'Sports', 'live');
    expect(r3.pinned).toBe(false);
    expect(r3.list).toEqual(['News']);
    expect(loadPinnedCategories('live')).toEqual(['News']);
  });

  it('triggers pin/unpin on 550ms OK hold (ignoring repeat keydowns) and selects on short OK press', () => {
    vi.useFakeTimers();
    const onSelect = vi.fn();
    const onTogglePin = vi.fn();

    act(() => {
      root.render(
        <PinnedCategoryRow
          group="Arabic Sports"
          countText="42"
          isActive={false}
          isPinned={false}
          onSelect={onSelect}
          onTogglePin={onTogglePin}
        />
      );
    });

    const btn = container.querySelector('button.smarters-cat-row');
    expect(btn).toBeTruthy();

    // 1. Short OK press (< 550ms) -> selects, does NOT pin
    act(() => {
      btn.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 13, which: 13, bubbles: true }));
      vi.advanceTimersByTime(150);
      btn.dispatchEvent(new KeyboardEvent('keyup', { keyCode: 13, which: 13, bubbles: true }));
    });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith('Arabic Sports');
    expect(onTogglePin).toHaveBeenCalledTimes(0);

    // 2. Long OK press (>= 550ms with LG TV repeat events) -> pins, does NOT select
    act(() => {
      btn.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 13, which: 13, bubbles: true }));
      vi.advanceTimersByTime(250);
      btn.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 13, which: 13, repeat: true, bubbles: true }));
      vi.advanceTimersByTime(CATEGORY_LONG_PRESS_MS);
      btn.dispatchEvent(new KeyboardEvent('keyup', { keyCode: 13, which: 13, bubbles: true }));
    });
    expect(onTogglePin).toHaveBeenCalledTimes(1);
    expect(onTogglePin).toHaveBeenCalledWith('Arabic Sports');
    expect(onSelect).toHaveBeenCalledTimes(1); // still 1 — not selected on hold release!
  });

  it('places pinned categories directly under ALL CONTENT, CONTINUE WATCHING, and FAVORITES in CategoryView', () => {
    vi.useFakeTimers();
    const groups = ['Action', 'Comedy', 'Arabic Drama', 'Sci-Fi'];
    const items = [
      { id: 'm1', type: 'movies', title: 'Movie 1', group: 'Action' },
      { id: 'm2', type: 'movies', title: 'Movie 2', group: 'Comedy' },
      { id: 'm3', type: 'movies', title: 'Movie 3', group: 'Arabic Drama' },
      { id: 'm4', type: 'movies', title: 'Movie 4', group: 'Sci-Fi' },
    ];

    act(() => {
      root.render(
        <CategoryView
          categoryType="movies"
          title="Movies"
          items={items}
          groups={groups}
          favorites={[]}
          continueWatching={[]}
          watchHistory={{}}
          azanSettings={null}
          kidsTimer={null}
          loadingSource={false}
          loadingMessage=""
          onSelectItem={vi.fn()}
          onResumeItem={vi.fn()}
          onRemoveContinueItem={vi.fn()}
          onToggleFavorite={vi.fn()}
          onBackHome={vi.fn()}
          onOpenAzan={vi.fn()}
          onOpenKids={vi.fn()}
        />
      );
    });
    act(() => {
      vi.advanceTimersByTime(60);
    });

    const getRowLabels = () =>
      Array.from(container.querySelectorAll('.smarters-cat-list .smarters-cat-row')).map((el) =>
        el.querySelector('.smarters-cat-text').textContent.trim()
      );

    // Before pinning: ALL CONTENT -> CONTINUE WATCHING -> FAVORITES -> RECENTLY ADDED -> Action -> Comedy -> Arabic Drama -> Sci-Fi
    expect(getRowLabels()).toEqual([
      'ALL CONTENT',
      'CONTINUE WATCHING',
      'FAVORITES',
      'RECENTLY ADDED',
      'Action',
      'Comedy',
      'Arabic Drama',
      'Sci-Fi',
    ]);

    // Long-press OK on "Arabic Drama" to pin it
    const dramaBtn = container.querySelector('[data-cat-group="Arabic Drama"]');
    expect(dramaBtn).toBeTruthy();
    act(() => {
      dramaBtn.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 13, which: 13, bubbles: true }));
      vi.advanceTimersByTime(CATEGORY_LONG_PRESS_MS + 50);
      dramaBtn.dispatchEvent(new KeyboardEvent('keyup', { keyCode: 13, which: 13, bubbles: true }));
    });

    // Exact requested order: under ALL CONTENT, CONTINUE WATCHING, and FAVORITES (and above RECENTLY ADDED!)
    expect(getRowLabels()).toEqual([
      'ALL CONTENT',
      'CONTINUE WATCHING',
      'FAVORITES',
      'Arabic Drama',
      'RECENTLY ADDED',
      'Action',
      'Comedy',
      'Sci-Fi',
    ]);
    expect(container.querySelector('[data-cat-group="Arabic Drama"]').getAttribute('data-pinned')).toBe('true');
    expect(container.textContent).toContain('Pinned "Arabic Drama" to top');

    // Long-press OK again on pinned "Arabic Drama" to unpin it -> returns to original position!
    const pinnedDramaBtn = container.querySelector('[data-cat-group="Arabic Drama"]');
    act(() => {
      pinnedDramaBtn.dispatchEvent(new KeyboardEvent('keydown', { keyCode: 13, which: 13, bubbles: true }));
      vi.advanceTimersByTime(CATEGORY_LONG_PRESS_MS + 50);
      pinnedDramaBtn.dispatchEvent(new KeyboardEvent('keyup', { keyCode: 13, which: 13, bubbles: true }));
    });

    expect(getRowLabels()).toEqual([
      'ALL CONTENT',
      'CONTINUE WATCHING',
      'FAVORITES',
      'RECENTLY ADDED',
      'Action',
      'Comedy',
      'Arabic Drama',
      'Sci-Fi',
    ]);
    expect(container.textContent).toContain('Unpinned "Arabic Drama"');
  });

  it('places pinned categories directly under ALL CONTENT and FAVORITES in LiveTvView', () => {
    vi.useFakeTimers();
    const groups = ['News', 'Kids', 'Arabic Sports', 'Movies'];
    const items = [
      { id: 'l1', type: 'live', title: 'Ch 1', group: 'News', url: 'http://srv/1.m3u8' },
      { id: 'l2', type: 'live', title: 'Ch 2', group: 'Arabic Sports', url: 'http://srv/2.m3u8' },
    ];

    act(() => {
      root.render(
        <LiveTvView
          items={items}
          groups={groups}
          favorites={[]}
          xtreamCreds={null}
          azanSettings={null}
          kidsTimer={null}
          externalPauseReason={null}
          loadingSource={false}
          loadingMessage=""
          onToggleFavorite={vi.fn()}
          onTriggerTestAzan={vi.fn()}
          onBackHome={vi.fn()}
          onOpenAzan={vi.fn()}
          onOpenKids={vi.fn()}
        />
      );
    });
    act(() => {
      vi.advanceTimersByTime(60);
    });

    const getLiveCatLabels = () =>
      Array.from(container.querySelectorAll('.smarters-cat-list .smarters-cat-row')).map((el) =>
        el.querySelector('.smarters-cat-label').textContent.replace('★', '').trim()
      );

    expect(getLiveCatLabels()).toEqual([
      'ALL CONTENT',
      'FAVORITES',
      'News',
      'Kids',
      'Arabic Sports',
      'Movies',
    ]);

    // Hold mouse down (Magic Remote long-press) on "Arabic Sports" -> pins right under FAVORITES!
    const sportsBtn = container.querySelector('[data-cat-group="Arabic Sports"]');
    expect(sportsBtn).toBeTruthy();
    act(() => {
      sportsBtn.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true }));
      vi.advanceTimersByTime(CATEGORY_LONG_PRESS_MS + 50);
      sportsBtn.dispatchEvent(new MouseEvent('mouseup', { button: 0, bubbles: true }));
      sportsBtn.click();
    });

    expect(getLiveCatLabels()).toEqual([
      'ALL CONTENT',
      'FAVORITES',
      'Arabic Sports',
      'News',
      'Kids',
      'Movies',
    ]);
    expect(container.querySelector('[data-cat-group="Arabic Sports"]').getAttribute('data-pinned')).toBe('true');
    expect(container.textContent).toContain('Pinned "Arabic Sports" to top');
  });
});

