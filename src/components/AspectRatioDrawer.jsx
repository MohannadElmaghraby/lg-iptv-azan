import React from 'react';
import {
  ASPECT_PRESETS,
  ASPECT_SCALE_MIN,
  ASPECT_SCALE_MAX,
  ASPECT_SCALE_STEP,
  DEFAULT_ASPECT_STATE,
  applyAspectPreset,
  adjustAspectAxis,
  isDefaultAspectState,
} from '../utils/videoAspect.js';

export default function AspectRatioDrawer({
  aspectState,
  onChangeAspect,
  onKeepAlive,
  onClose,
}) {
  const cur = aspectState || DEFAULT_ASPECT_STATE;
  const isDefault = isDefaultAspectState(cur);

  const handleAxisStep = function (axis, delta) {
    const next = adjustAspectAxis(cur, axis, delta);
    if (onChangeAspect) onChangeAspect(next);
    if (onKeepAlive) onKeepAlive();
  };

  const handlePreset = function (presetId) {
    const next = applyAspectPreset(presetId);
    if (onChangeAspect) onChangeAspect(next);
    if (onKeepAlive) onKeepAlive();
  };

  const handleReset = function () {
    const next = Object.assign({}, DEFAULT_ASPECT_STATE);
    if (onChangeAspect) onChangeAspect(next);
    if (onKeepAlive) onKeepAlive();
  };

  return (
    <div
      className="panel player-drawer aspect-drawer"
      onClick={function (e) { e.stopPropagation(); }}
    >
      <div className="aspect-drawer-header">
        <div>
          <div className="aspect-drawer-title">Aspect &amp; Screen Fit</div>
          <div className="aspect-drawer-sub">
            Adjust Top/Bottom or Left/Right independently
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center' }}>
          {!isDefault && (
            <button
              type="button"
              data-focusable="true"
              className="aspect-mini-btn"
              style={{ marginRight: 8 }}
              onClick={handleReset}
            >
              Reset
            </button>
          )}
          <button
            type="button"
            data-focusable="true"
            className="aspect-mini-btn"
            onClick={function () { if (onClose) onClose(); }}
          >
            Done
          </button>
        </div>
      </div>

      {/* Independent Vertical Control: Top & Bottom ONLY (Left/Right untouched) */}
      <div className="aspect-axis-row">
        <div className="aspect-axis-info">
          <div className="aspect-axis-label">Top &amp; Bottom (Height)</div>
          <div className="aspect-axis-hint">Left &amp; Right stay fixed</div>
        </div>
        <div className="aspect-stepper">
          <button
            type="button"
            data-focusable="true"
            className="aspect-step-btn"
            aria-label="Shrink Top and Bottom"
            disabled={cur.scaleY <= ASPECT_SCALE_MIN}
            onClick={function () { handleAxisStep('y', -ASPECT_SCALE_STEP); }}
          >
            −
          </button>
          <span
            className={'aspect-step-val' + (cur.scaleY !== 100 ? ' modified' : '')}
            data-testid="aspect-val-y"
          >
            {cur.scaleY}%
          </span>
          <button
            type="button"
            data-focusable="true"
            className="aspect-step-btn"
            aria-label="Stretch Top and Bottom"
            disabled={cur.scaleY >= ASPECT_SCALE_MAX}
            onClick={function () { handleAxisStep('y', ASPECT_SCALE_STEP); }}
          >
            +
          </button>
        </div>
      </div>

      {/* Independent Horizontal Control: Left & Right ONLY (Top/Bottom untouched) */}
      <div className="aspect-axis-row">
        <div className="aspect-axis-info">
          <div className="aspect-axis-label">Left &amp; Right (Width)</div>
          <div className="aspect-axis-hint">Top &amp; Bottom stay fixed</div>
        </div>
        <div className="aspect-stepper">
          <button
            type="button"
            data-focusable="true"
            className="aspect-step-btn"
            aria-label="Shrink Left and Right"
            disabled={cur.scaleX <= ASPECT_SCALE_MIN}
            onClick={function () { handleAxisStep('x', -ASPECT_SCALE_STEP); }}
          >
            −
          </button>
          <span
            className={'aspect-step-val' + (cur.scaleX !== 100 ? ' modified' : '')}
            data-testid="aspect-val-x"
          >
            {cur.scaleX}%
          </span>
          <button
            type="button"
            data-focusable="true"
            className="aspect-step-btn"
            aria-label="Stretch Left and Right"
            disabled={cur.scaleX >= ASPECT_SCALE_MAX}
            onClick={function () { handleAxisStep('x', ASPECT_SCALE_STEP); }}
          >
            +
          </button>
        </div>
      </div>

      {/* One-Click Presets */}
      <div className="aspect-presets-label">Quick Presets</div>
      <div className="btn-row" style={{ marginBottom: 0 }}>
        {ASPECT_PRESETS.map(function (preset) {
          const isActive = cur.presetId === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              data-focusable="true"
              className={'chip' + (isActive ? ' active' : '')}
              onClick={function () { handlePreset(preset.id); }}
            >
              {preset.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
