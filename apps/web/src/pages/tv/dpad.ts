/**
 * Moving focus with a TV remote's arrows (docs/design/TV_APP.md). Every control on the TV
 * screens has the `tv-focus` class; an arrow moves to the nearest one in that direction, the way
 * TV apps do. No library: the screens are small, and this keeps the page plain HTML.
 */

export type Direction = "up" | "down" | "left" | "right";

const KEYS: Record<string, Direction> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
};

export function directionOf(key: string): Direction | undefined {
  return KEYS[key];
}

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/**
 * The best next box from `from` in a direction: it must lie that way; nearer along the
 * direction wins, and being out of line costs more than being far (so Down picks the poster
 * below, not one diagonally across). "Out of line" is the gap between the two boxes sideways,
 * not between their middles: a wide box (the search bar) right beneath a small one is in line,
 * wherever its middle is. Middles only break ties between boxes that are both in line.
 */
export function nextIndex(from: Box, boxes: Box[], dir: Direction): number {
  const cx = (b: Box) => (b.left + b.right) / 2;
  const cy = (b: Box) => (b.top + b.bottom) / 2;
  const gapX = (b: Box) => Math.max(0, b.left - from.right, from.left - b.right);
  const gapY = (b: Box) => Math.max(0, b.top - from.bottom, from.top - b.bottom);
  let best = -1;
  let bestScore = Infinity;
  boxes.forEach((b, i) => {
    let along: number;
    let gap: number;
    let offset: number;
    switch (dir) {
      case "up":
        along = from.top - b.bottom;
        gap = gapX(b);
        offset = Math.abs(cx(b) - cx(from));
        break;
      case "down":
        along = b.top - from.bottom;
        gap = gapX(b);
        offset = Math.abs(cx(b) - cx(from));
        break;
      case "left":
        along = from.left - b.right;
        gap = gapY(b);
        offset = Math.abs(cy(b) - cy(from));
        break;
      case "right":
        along = b.left - from.right;
        gap = gapY(b);
        offset = Math.abs(cy(b) - cy(from));
        break;
    }
    // Overlapping slightly still counts as that way (grids with gaps of a few pixels).
    if (along < -4) return;
    const score = Math.max(along, 0) + gap * 2 + offset * 0.1;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  });
  return best;
}

/** Moves focus one step; returns whether it moved (so the key can be left alone if not). */
export function moveFocus(root: HTMLElement, dir: Direction): boolean {
  const all = [...root.querySelectorAll<HTMLElement>(".tv-focus")].filter(
    (el) => !(el as HTMLButtonElement).disabled && el.offsetParent !== null,
  );
  if (!all.length) return false;
  const current = document.activeElement as HTMLElement | null;
  if (!current || !all.includes(current)) {
    // Nothing focused yet (the page loaded before the TV gave it focus): start where the screen
    // starts, not at the top corner.
    (all.find((el) => el.hasAttribute("data-tv-start")) ?? all[0]!).focus();
    return true;
  }
  const others = all.filter((el) => el !== current);
  const i = nextIndex(
    current.getBoundingClientRect(),
    others.map((el) => el.getBoundingClientRect()),
    dir,
  );
  if (i < 0) return false;
  const next = others[i]!;
  next.focus();
  next.scrollIntoView({ block: "nearest", inline: "nearest" });
  return true;
}
