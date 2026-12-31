import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  DEFAULT_ASPECT_STATE,
  ASPECT_SCALE_MIN,
  ASPECT_SCALE_MAX,
  applyAspectPreset,
  adjustAspectAxis,
  buildVideoAspectStyle,
  getAspectDisplayLabel,
  isDefaultAspectState,
} from '../utils/videoAspect.js';
import AspectRatioDrawer from '../components/AspectRatioDrawer.jsx';

describe('Video Player Independent Aspect Ratio & Screen Fit', () => {
  let container;
  let root;

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      if (root) root.unmount();
    });
    if (container && container.parentNode) container.parentNode.removeChild(container);
  });

  it('shrinks or stretches Top/Bottom independently without touching Left/Right', () => {
    let state = DEFAULT_ASPECT_STATE;
    expect(isDefaultAspectState(state)).toBe(true);
    expect(getAspectDisplayLabel(state)).toBe('Fit');
    expect(buildVideoAspectStyle(state)).toEqual({
      width: '100%',
      height: '100%',
      objectFit: 'contain',
    });

    // Shrink Top/Bottom by 15% (fixes stretched-up tall video without touching width)
    state = adjustAspectAxis(state, 'y', -15);
    expect(state.scaleY).toBe(85);
    expect(state.scaleX).toBe(100);
    expect(state.objectFit).toBe('contain');
    expect(getAspectDisplayLabel(state)).toBe('V 85%');

    const shrunkStyle = buildVideoAspectStyle(state);
    expect(shrunkStyle.transform).toBe('scale(1, 0.85)');
    expect(shrunkStyle.WebkitTransform).toBe('scale(1, 0.85)');
    expect(shrunkStyle.objectFit).toBe('contain');

    // Stretch Top/Bottom to 130% (still leaves Left/Right untouched at 1.0)
    state = adjustAspectAxis(DEFAULT_ASPECT_STATE, 'y', 30);
    expect(state.scaleY).toBe(130);
    expect(state.scaleX).toBe(100);
    expect(buildVideoAspectStyle(state).transform).toBe('scale(1, 1.3)');
    expect(getAspectDisplayLabel(state)).toBe('V 130%');
  });

  it('adjusts Left/Right independently and clamps both axes safely between 60% and 150%', () => {
    let state = adjustAspectAxis(DEFAULT_ASPECT_STATE, 'x', -10);
    expect(state.scaleX).toBe(90);
    expect(state.scaleY).toBe(100);
    expect(buildVideoAspectStyle(state).transform).toBe('scale(0.9, 1)');
    expect(getAspectDisplayLabel(state)).toBe('H 90%');

    const low = adjustAspectAxis(DEFAULT_ASPECT_STATE, 'y', -200);
    expect(low.scaleY).toBe(ASPECT_SCALE_MIN);
    const high = adjustAspectAxis(DEFAULT_ASPECT_STATE, 'x', 200);
    expect(high.scaleX).toBe(ASPECT_SCALE_MAX);

    const both = adjustAspectAxis(state, 'y', -15);
    expect(getAspectDisplayLabel(both)).toBe('H 90% / V 85%');
  });

  it('applies one-click presets accurately including Stretch Top/Bottom and Shrink Top/Bottom', () => {
    const vStretch = applyAspectPreset('v_stretch');
    expect(vStretch.scaleX).toBe(100);
    expect(vStretch.scaleY).toBe(133);
    expect(buildVideoAspectStyle(vStretch).transform).toBe('scale(1, 1.33)');

    const vShrink = applyAspectPreset('v_shrink');
    expect(vShrink.scaleX).toBe(100);
    expect(vShrink.scaleY).toBe(82);
    expect(buildVideoAspectStyle(vShrink).transform).toBe('scale(1, 0.82)');

    const zoom = applyAspectPreset('zoom');
    expect(zoom.objectFit).toBe('cover');
    expect(buildVideoAspectStyle(zoom).transform).toBe('scale(1.18, 1.18)');
  });

  it('AspectRatioDrawer updates Top/Bottom, presets, and Reset interactively', () => {
    let current = DEFAULT_ASPECT_STATE;
    const onKeepAlive = vi.fn();
    const onClose = vi.fn();

    const rerender = () => {
      act(() => {
        root.render(
          <AspectRatioDrawer
            aspectState={current}
            onChangeAspect={(next) => {
              current = next;
              rerender();
            }}
            onKeepAlive={onKeepAlive}
            onClose={onClose}
          />
        );
      });
    };

    rerender();
    expect(container.querySelector('[data-testid="aspect-val-y"]').textContent).toBe('100%');
    expect(container.querySelector('[data-testid="aspect-val-x"]').textContent).toBe('100%');

    // Tap Shrink Top & Bottom twice -> 90% vertical, 100% horizontal
    const shrinkV = container.querySelector('button[aria-label="Shrink Top and Bottom"]');
    act(() => { shrinkV.click(); });
    act(() => { shrinkV.click(); });
    expect(container.querySelector('[data-testid="aspect-val-y"]').textContent).toBe('90%');
    expect(container.querySelector('[data-testid="aspect-val-x"]').textContent).toBe('100%');

    // Click preset "Stretch Top/Bottom"
    const buttons = container.querySelectorAll('button');
    let stretchBtn = null;
    let resetBtn = null;
    for (let i = 0; i < buttons.length; i += 1) {
      const txt = buttons[i].textContent.trim();
      if (txt === 'Stretch Top/Bottom') stretchBtn = buttons[i];
      if (txt === 'Reset') resetBtn = buttons[i];
    }
    expect(stretchBtn).toBeTruthy();
    expect(resetBtn).toBeTruthy();

    act(() => { stretchBtn.click(); });
    expect(container.querySelector('[data-testid="aspect-val-y"]').textContent).toBe('133%');
    expect(container.querySelector('[data-testid="aspect-val-x"]').textContent).toBe('100%');

    // Click Reset -> back to 100% / 100%
    act(() => { resetBtn.click(); });
    expect(container.querySelector('[data-testid="aspect-val-y"]').textContent).toBe('100%');
    expect(container.querySelector('[data-testid="aspect-val-x"]').textContent).toBe('100%');
    expect(onKeepAlive).toHaveBeenCalled();
  });
});
