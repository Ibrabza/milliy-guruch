import type { KeyboardEvent, PointerEvent } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';

const STORAGE_KEY = 'milliy-guruch:sidebar-width';

/** Narrow enough to still fit the longest nav label without clipping. */
export const SIDEBAR_MIN = 220;
export const SIDEBAR_MAX = 420;
/** The width the design specifies; the handle only departs from it on request. */
export const SIDEBAR_DEFAULT = 264;

/** How far one arrow-key press moves the edge. */
const STEP = 16;

function clamp(width: number): number {
  return Math.min(Math.max(Math.round(width), SIDEBAR_MIN), SIDEBAR_MAX);
}

function readStored(): number {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw === null) return SIDEBAR_DEFAULT;
    const parsed = Number(raw);
    // A hand-edited or stale value is clamped rather than trusted: a sidebar
    // stored at 4000px would otherwise leave no room for the content.
    return Number.isFinite(parsed) ? clamp(parsed) : SIDEBAR_DEFAULT;
  } catch {
    return SIDEBAR_DEFAULT;
  }
}

/**
 * Owns the width of the left rail and the handle that changes it.
 *
 * The handle is draggable, nudgeable with the arrow keys and resettable by
 * double-click or Home, and the chosen width outlives the session — someone who
 * widens the rail once should not have to do it again tomorrow.
 */
export function useSidebarWidth() {
  const [width, setWidth] = useState(readStored);
  const [isDragging, setIsDragging] = useState(false);
  const dragOrigin = useRef<{ x: number; width: number } | null>(null);

  // Written once the width settles rather than on every pointer move, so a
  // drag across the screen is one storage write instead of hundreds.
  useEffect(() => {
    if (isDragging) return;
    try {
      localStorage.setItem(STORAGE_KEY, String(width));
    } catch {
      // Storage being unavailable only costs the preference, not the resize.
    }
  }, [width, isDragging]);

  // While the pointer is down the cursor belongs to the drag, wherever it
  // travels, and text under it must not start highlighting.
  useEffect(() => {
    if (!isDragging) return;
    const { style } = document.body;
    const previousCursor = style.cursor;
    const previousSelect = style.userSelect;
    style.cursor = 'col-resize';
    style.userSelect = 'none';
    return () => {
      style.cursor = previousCursor;
      style.userSelect = previousSelect;
    };
  }, [isDragging]);

  const onPointerDown = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      // Only the primary button drags; a right-click should open the menu.
      if (event.button !== 0) return;
      event.preventDefault();
      dragOrigin.current = { x: event.clientX, width };
      // Capture keeps the moves coming even when the pointer outruns the
      // 5px handle, which at speed it always does.
      event.currentTarget.setPointerCapture(event.pointerId);
      setIsDragging(true);
    },
    [width],
  );

  const onPointerMove = useCallback((event: PointerEvent<HTMLDivElement>) => {
    const origin = dragOrigin.current;
    if (!origin) return;
    setWidth(clamp(origin.width + (event.clientX - origin.x)));
  }, []);

  const endDrag = useCallback((event: PointerEvent<HTMLDivElement>) => {
    if (!dragOrigin.current) return;
    dragOrigin.current = null;
    event.currentTarget.releasePointerCapture(event.pointerId);
    setIsDragging(false);
  }, []);

  const onKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      setWidth((current) => clamp(current - STEP));
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      setWidth((current) => clamp(current + STEP));
    } else if (event.key === 'Home') {
      event.preventDefault();
      setWidth(SIDEBAR_DEFAULT);
    }
  }, []);

  const reset = useCallback(() => setWidth(SIDEBAR_DEFAULT), []);

  return {
    width,
    isDragging,
    /** Spread onto the handle element. */
    handleProps: {
      onPointerDown,
      onPointerMove,
      onPointerUp: endDrag,
      onPointerCancel: endDrag,
      onKeyDown,
      onDoubleClick: reset,
    },
  };
}
