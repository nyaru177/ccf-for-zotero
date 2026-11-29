let activeTask: symbol | undefined;

export function isClassificationRunning(): boolean {
  return activeTask !== undefined;
}

export function tryStartClassification(): (() => void) | undefined {
  if (isClassificationRunning()) return undefined;
  const task = Symbol();
  activeTask = task;
  return () => {
    if (activeTask === task) activeTask = undefined;
  };
}
