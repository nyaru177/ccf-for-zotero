export function countCachedStates(
  items: Record<string, { source: string }>,
): { total: number; manual: number; auto: number } {
  const states = Object.values(items);
  const manual = states.filter((state) => state.source === "manual").length;
  return { total: states.length, manual, auto: states.length - manual };
}

export function clearAutomaticStates<T extends { source: string }>(
  store: { version: number; items: Record<string, T> },
  save: (store: { version: number; items: Record<string, T> }) => void,
): number {
  const entries = Object.entries(store.items);
  const manual = entries.filter(([, state]) => state.source === "manual");
  const cleared = entries.length - manual.length;
  if (cleared > 0) {
    save({ ...store, items: Object.fromEntries(manual) });
  }
  return cleared;
}
