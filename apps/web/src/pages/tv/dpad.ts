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
 * below, not one diagonally across).
 */
export function nextIndex(from: Box, boxes: Box[], dir: Direction): number {
  const cx = (b: Box) => (b.left + b.right) / 2;
  const cy = (b: Box) => (b.top + b.bottom) / 2;
  let best = -1;
  let bestScore = Infinity;
  boxes.forEach((b, i) => {
    let along: number;
    let across: number;
    switch (dir) {
      case "up":
        along = from.top - b.bottom;
        across = Math.abs(cx(b) - cx(from));
        break;
      case "down":
        along = b.top - from.bottom;
        across = Math.abs(cx(b) - cx(from));
        break;
      case "left":
        along = from.left - b.right;
        across = Math.abs(cy(b) - cy(from));
        break;
      case "right":
        along = b.left - from.right;
        across = Math.abs(cy(b) - cy(from));
        break;
    }
    // Overlapping slightly still counts as that way (grids with gaps of a few pixels).
    if (along < -4) return;
    const score = Math.max(along, 0) + across * 2;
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
    all[0]!.focus();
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
