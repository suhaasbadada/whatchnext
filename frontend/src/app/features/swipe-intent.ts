export type Direction = 'left' | 'right' | 'up' | 'down';

export interface SwipeIntent {
  axis: 'x' | 'y' | null;
  direction: Direction | null;
}

export function swipeIntent(x: number, y: number, elapsed: number, distance: number,
                            previous: SwipeIntent['axis']): SwipeIntent {
  const horizontal = Math.abs(x);
  const vertical = Math.abs(y);
  const extent = Math.max(horizontal, vertical);
  if (extent < 9) return { axis: null, direction: null };
  // Stick with the chosen axis near the diagonal, but allow real changes of mind.
  const axis = previous === 'x' && horizontal >= vertical * .72 ? 'x'
    : previous === 'y' && vertical >= horizontal * .72 ? 'y'
    : horizontal >= vertical ? 'x' : 'y';
  const delta = axis === 'x' ? x : y;
  const travel = Math.abs(delta);
  const quickFlick = elapsed <= 125 && travel >= 18 && travel / Math.max(elapsed, 1) >= .38;
  const direction = travel >= distance || extent >= distance * 1.45 || quickFlick
    ? axis === 'x' ? delta < 0 ? 'left' : 'right' : delta < 0 ? 'up' : 'down'
    : null;
  return { axis, direction };
}
