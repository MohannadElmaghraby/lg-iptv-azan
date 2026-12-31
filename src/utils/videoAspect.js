/**
 * Video Aspect Ratio & Independent Axis Scaling (LG webOS 4.0 / Chromium 53 safe).
 *
 * Allows users to:
 * - Stretch or shrink ONLY Top/Bottom (Vertical `scaleY`) without touching Left/Right.
 * - Stretch or shrink ONLY Left/Right (Horizontal `scaleX`) without touching Top/Bottom.
 * - Pick one-click presets (Fit, 16:9 Fill, Stretch Top/Bottom, Shrink Top/Bottom, Cinema 21:9, 4:3, Zoom).
 */

export const ASPECT_SCALE_MIN = 60;
export const ASPECT_SCALE_MAX = 150;
export const ASPECT_SCALE_STEP = 5;

export const ASPECT_PRESETS = [
  {
    id: 'fit',
    label: 'Fit (Original)',
    shortLabel: 'Fit',
    objectFit: 'contain',
    scaleX: 100,
    scaleY: 100,
  },
  {
    id: '16_9',
    label: '16:9 Fill',
    shortLabel: '16:9 Fill',
    objectFit: 'fill',
    scaleX: 100,
    scaleY: 100,
  },
  {
    id: 'v_stretch',
    label: 'Stretch Top/Bottom',
    shortLabel: 'V 133%',
    objectFit: 'contain',
    scaleX: 100,
    scaleY: 133,
  },
  {
    id: 'v_shrink',
    label: 'Shrink Top/Bottom',
    shortLabel: 'V 82%',
    objectFit: 'contain',
    scaleX: 100,
    scaleY: 82,
  },
  {
    id: 'cinema',
    label: 'Cinema 21:9',
    shortLabel: '21:9',
    objectFit: 'contain',
    scaleX: 100,
    scaleY: 74,
  },
  {
    id: '4_3',
    label: '4:3 Classic',
    shortLabel: '4:3',
    objectFit: 'fill',
    scaleX: 75,
    scaleY: 100,
  },
  {
    id: 'zoom',
    label: 'Zoom (All Sides)',
    shortLabel: 'Zoom',
    objectFit: 'cover',
    scaleX: 118,
    scaleY: 118,
  },
];

export const DEFAULT_ASPECT_STATE = {
  presetId: 'fit',
  objectFit: 'contain',
  scaleX: 100,
  scaleY: 100,
};

export function clampAspectScale(pct) {
  const num = Math.round(Number(pct) || 100);
  if (num < ASPECT_SCALE_MIN) return ASPECT_SCALE_MIN;
  if (num > ASPECT_SCALE_MAX) return ASPECT_SCALE_MAX;
  return num;
}

export function applyAspectPreset(presetId) {
  for (let i = 0; i < ASPECT_PRESETS.length; i += 1) {
    if (ASPECT_PRESETS[i].id === presetId) {
      const p = ASPECT_PRESETS[i];
      return {
        presetId: p.id,
        objectFit: p.objectFit,
        scaleX: p.scaleX,
        scaleY: p.scaleY,
      };
    }
  }
  return Object.assign({}, DEFAULT_ASPECT_STATE);
}

/**
 * Independently adjusts either vertical ('y' -> Top/Bottom) or horizontal ('x' -> Left/Right)
 * scale percentage without altering the other axis or changing `objectFit`.
 */
export function adjustAspectAxis(state, axis, deltaPct) {
  const base = state || DEFAULT_ASPECT_STATE;
  const nextX = axis === 'x' ? clampAspectScale((base.scaleX || 100) + deltaPct) : clampAspectScale(base.scaleX || 100);
  const nextY = axis === 'y' ? clampAspectScale((base.scaleY || 100) + deltaPct) : clampAspectScale(base.scaleY || 100);
  const nextFit = base.objectFit || 'contain';

  // Match an exact preset if the user dials back into one
  let matchedPreset = 'custom';
  for (let i = 0; i < ASPECT_PRESETS.length; i += 1) {
    const p = ASPECT_PRESETS[i];
    if (p.objectFit === nextFit && p.scaleX === nextX && p.scaleY === nextY) {
      matchedPreset = p.id;
      break;
    }
  }

  return {
    presetId: matchedPreset,
    objectFit: nextFit,
    scaleX: nextX,
    scaleY: nextY,
  };
}

export function isDefaultAspectState(state) {
  if (!state) return true;
  return (state.objectFit || 'contain') === 'contain' && (state.scaleX || 100) === 100 && (state.scaleY || 100) === 100;
}

export function buildVideoAspectStyle(state) {
  const cur = state || DEFAULT_ASPECT_STATE;
  const sx = Number(((cur.scaleX || 100) / 100).toFixed(3));
  const sy = Number(((cur.scaleY || 100) / 100).toFixed(3));
  const style = {
    width: '100%',
    height: '100%',
    objectFit: cur.objectFit || 'contain',
  };

  if (sx !== 1 || sy !== 1) {
    const tf = 'scale(' + sx + ', ' + sy + ')';
    style.WebkitTransform = tf;
    style.transform = tf;
    style.WebkitTransformOrigin = 'center center';
    style.transformOrigin = 'center center';
  }
  return style;
}

export function getAspectDisplayLabel(state) {
  const cur = state || DEFAULT_ASPECT_STATE;
  if (cur.presetId && cur.presetId !== 'custom') {
    for (let i = 0; i < ASPECT_PRESETS.length; i += 1) {
      if (ASPECT_PRESETS[i].id === cur.presetId) {
        return ASPECT_PRESETS[i].shortLabel;
      }
    }
  }
  const x = cur.scaleX || 100;
  const y = cur.scaleY || 100;
  if (x === 100 && y !== 100) {
    return 'V ' + y + '%';
  }
  if (y === 100 && x !== 100) {
    return 'H ' + x + '%';
  }
  if (x !== 100 && y !== 100) {
    return 'H ' + x + '% / V ' + y + '%';
  }
  return cur.objectFit === 'fill' ? '16:9 Fill' : 'Fit';
}
