const STEP = 1000;

/** Key for an item placed after `prev` (null = first item). */
export function keyAfter(prev: number | null): number {
  return prev === null ? STEP : prev + STEP;
}

/** Key placed between two neighbours; either side may be open-ended. */
export function keyBetween(a: number | null, b: number | null): number {
  if (a === null && b === null) return STEP;
  if (a === null) return (b as number) - STEP;
  if (b === null) return a + STEP;
  return (a + b) / 2;
}
