/** The step numbers a step's words lean on ("from step 5"), so skipping one can be flagged. */
export function stepsUsed(text: string): number[] {
  const found = new Set<number>();
  for (const m of text.matchAll(/\bsteps?\s+(\d+)(?:\s*(?:,|and|&)\s*(\d+))*/gi))
    for (const d of m[0].match(/\d+/g) ?? []) found.add(Number(d));
  return [...found];
}
