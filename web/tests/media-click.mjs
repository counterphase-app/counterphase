/** Media controls and Feed rows can move while the first layout settles. Click the stable, visible target with Chrome input. */
export async function clickMediaTarget(page, selector) {
  const point = await page.until(async (css) => {
    await document.fonts.ready;
    const target = [...document.querySelectorAll(css)].find((element) => element.getClientRects().length && getComputedStyle(element).visibility === 'visible');
    if (!target) return null;
    target.scrollIntoView({ block: 'center', inline: 'nearest' });
    const centre = () => {
      const { left, top, width, height } = target.getBoundingClientRect();
      return { x: left + width / 2, y: top + height / 2 };
    };
    const before = centre();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const { x, y } = centre();
    return x === before.x && y === before.y && target.contains(document.elementFromPoint(x, y)) && { x, y };
  }, selector).catch((cause) => { throw new Error(`No stable visible click target for ${selector}`, { cause }); });
  for (const type of ['mousePressed', 'mouseReleased']) {
    await page.call('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
  }
}

export async function openFeedMediaItem(page) {
  // The place title is set when the app has applied its initial address.
  await page.until(() => document.title === 'Brief · Counterphase');
  await clickMediaTarget(page, `nav [data-action="nav"][data-section="feed"]`);
  await page.until(() => location.pathname === '/feed');
  await clickMediaTarget(page, '.lp [data-action="select-item"], .feed-col [data-action="select-item"]');
}
