type CacheChangeListener = () => void;

const listeners = new Set<CacheChangeListener>();

export function subscribeCacheChanges(listener: CacheChangeListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function notifyCacheChanged(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // Never let a UI subscriber break storage persistence.
    }
  }
}
