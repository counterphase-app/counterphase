/** Give a visible change a frame before doing more work. Hidden tabs cannot wait for a frame. */
export function afterNextPaint() {
  if (typeof document === 'undefined' || document.hidden || typeof requestAnimationFrame !== 'function') return null;
  return new Promise((resolve) => {
    let frame;
    const finish = () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('visibilitychange', finish);
      resolve();
    };
    document.addEventListener('visibilitychange', finish);
    frame = requestAnimationFrame(() => { frame = requestAnimationFrame(finish); });
  });
}
