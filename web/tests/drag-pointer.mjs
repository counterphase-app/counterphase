/** Use Chrome's mouse input so the browser has to start and accept a native drag. */
export async function dragPointer(page, from, to, inspect) {
  const source = await page.until(async (selector) => {
    const row = document.querySelector(selector);
    if (!row?.draggable) return null;
    const surface = row.querySelector('.item') || row;
    surface.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    // The first Feed layout can shift between finding the row and Chrome delivering the press.
    const centre = () => {
      const box = surface.getBoundingClientRect();
      return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    };
    await document.fonts.ready;
    const before = centre();
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const { x, y } = centre();
    return x === before.x && y === before.y && surface.contains(document.elementFromPoint(x, y)) && { x, y };
  }, from);
  const mouse = (type, point, buttons) => page.call('Input.dispatchMouseEvent', {
    type, ...point, button: type === 'mouseMoved' && !buttons ? 'none' : 'left', buttons, clickCount: 1,
  });
  await mouse('mouseMoved', source, 0);
  await mouse('mousePressed', source, 1);
  try {
    await mouse('mouseMoved', { x: source.x + 12, y: source.y + 2 }, 1);
    // The app only exposes empty groups once it has accepted a native item drag.
    await page.until(() => Boolean(document.querySelector('.is-drop-available')));
    const target = await page.until((selector) => {
      const element = [...document.querySelectorAll(selector)].find((one) => one.getClientRects().length);
      if (!element) return null;
      element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      const box = (element.querySelector('.group-fold') || element).getBoundingClientRect();
      const x = box.left + box.width / 2;
      const y = box.top + box.height / 2;
      return element.contains(document.elementFromPoint(x, y)) && { x, y };
    }, to);
    await mouse('mouseMoved', { x: target.x + 2, y: target.y + 1 }, 1);
    await mouse('mouseMoved', target, 1);
    await inspect?.();
    await mouse('mouseReleased', target, 0);
  } catch (err) {
    await mouse('mouseReleased', source, 0);
    throw err;
  }
}
