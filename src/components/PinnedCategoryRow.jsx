import React, { useEffect, useRef } from 'react';
import { WEBOS_KEYS } from '../utils/spatialNav.js';
import AppIcon from './AppIcon.jsx';

export const CATEGORY_LONG_PRESS_MS = 550;

/**
 * Category sidebar row supporting:
 * - Short press OK / Click -> select category
 * - Long press OK / Mouse down (550ms) -> pin / unpin category to top of list
 */
const PinnedCategoryRow = React.memo(function PinnedCategoryRow({
  group,
  countText,
  isActive,
  isPinned,
  dataGroupIdx,
  onSelect,
  onTogglePin,
  onFocusRow,
}) {
  const holdTimerRef = useRef(null);
  const holdTriggeredRef = useRef(false);

  const clearHold = function () {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  };

  useEffect(function () {
    return clearHold;
  }, []);

  const handleKeyDown = function (e) {
    const code = e.keyCode || e.which;
    if (code !== WEBOS_KEYS.OK) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;
    holdTriggeredRef.current = false;
    clearHold();
    if (onTogglePin) {
      holdTimerRef.current = setTimeout(function () {
        holdTriggeredRef.current = true;
        onTogglePin(group);
      }, CATEGORY_LONG_PRESS_MS);
    }
  };

  const handleKeyUp = function (e) {
    const code = e.keyCode || e.which;
    if (code !== WEBOS_KEYS.OK) return;
    e.preventDefault();
    e.stopPropagation();
    clearHold();
    if (holdTriggeredRef.current) {
      holdTriggeredRef.current = false;
      return;
    }
    onSelect(group);
  };

  const handleMouseDown = function (e) {
    if (e && e.button !== 0) return;
    holdTriggeredRef.current = false;
    clearHold();
    if (onTogglePin) {
      holdTimerRef.current = setTimeout(function () {
        holdTriggeredRef.current = true;
        onTogglePin(group);
      }, CATEGORY_LONG_PRESS_MS);
    }
  };

  const handleClick = function () {
    clearHold();
    if (holdTriggeredRef.current) {
      holdTriggeredRef.current = false;
      return;
    }
    onSelect(group);
  };

  return (
    <button
      type="button"
      data-focusable="true"
      data-cat-group={group}
      data-pinned={isPinned ? 'true' : 'false'}
      data-group-idx={dataGroupIdx !== undefined ? dataGroupIdx : undefined}
      className={'smarters-cat-row' + (isPinned ? ' pinned' : '') + (isActive ? ' active' : '')}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      onMouseDown={handleMouseDown}
      onMouseUp={clearHold}
      onMouseLeave={clearHold}
      onBlur={clearHold}
      onClick={handleClick}
      onFocus={onFocusRow}
    >
      <span className="smarters-cat-label">
        {isPinned && (
          <AppIcon name="pin" size={16} color="#facc15" style={{ marginRight: 8 }} />
        )}
        <span className="smarters-cat-text" dir="auto">{group}</span>
      </span>
      <span className="smarters-cat-count">{countText}</span>
    </button>
  );
});

export default PinnedCategoryRow;
