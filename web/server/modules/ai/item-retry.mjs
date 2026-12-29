// Retry a failed batch once, then halve it after each failure until only the bad item remains.
export function itemRetry(previous, size, at) {
  const tries = (previous?.failedTries || 0) + 1;
  const maxBatch = tries === 1 ? size : Math.ceil(size / 2);
  const retry = size > 1 || tries === 1 || tries === 2 && previous?.retrySize === 1;
  return {
    failedTries: tries,
    ...(retry ? { retrySize: maxBatch, retryAt: at + (tries === 1 ? 2_000 : 5_000) } : {}),
  };
}

export function retrySize(state, size) {
  return Math.min(state?.retrySize || size, size);
}
