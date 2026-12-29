/** Keeps the order and geometry of the list independently of which rows have DOM nodes. */

const OVERSCAN = 420;
const EDGE = 110;
const WATCHED_EDGE = 160;
const EDGE_MARGIN = 140;
const CARD_OVERSCAN = 3000;
const CARD_EDGE = 1700;
const CARD_EDGE_MARGIN = 1600;
const CARD_WARM_ROWS = 16;
const SHORT_LIST = 80;
const START = '[data-window-start]';
const ROW = '[data-window-row]';
const regions = new WeakMap();
const idOf = (item) => item.id;
const pixels = (amount) => Math.round(Math.max(0, amount));

/** A cumulative height at each row boundary, with columns sharing the height of their tallest row. */
export function rowOffsets(keys, sizes, estimate, columns = 1) {
  const offsets = new Float64Array(keys.length + 1);
  let top = 0;
  for (let start = 0; start < keys.length; start += columns) {
    const end = Math.min(start + columns, keys.length);
    let height = 0;
    for (let i = start; i < end; i++) {
      offsets[i] = top;
      height = Math.max(height, sizes.get(keys[i]) ?? estimate);
    }
    top += height;
  }
  offsets[keys.length] = top;
  return offsets;
}

function boundary(offsets, y) {
  let lo = 0;
  let hi = offsets.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid] < y) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function windowRange(offsets, top, bottom, columns = 1) {
  const count = offsets.length - 1;
  if (top >= offsets[count]) return [count, count];
  if (bottom <= 0) return [0, 0];
  const from = Math.max(0, boundary(offsets, top) - 1);
  const through = Math.max(0, boundary(offsets, bottom));
  return [Math.floor(from / columns) * columns, Math.min(count, Math.ceil(through / columns) * columns)];
}

/** Use the full order for range selection, including rows the scroller has not drawn. */
export function listedIds(list, selector) {
  const result = new Set();
  for (const node of list?.querySelectorAll(`${START}, ${selector}`) || []) {
    if (node.matches(START)) {
      const region = regions.get(node);
      if (region?.end.parentElement?.getClientRects().length && !node.closest('details:not([open])')) {
        for (const id of region.ids) if (id) result.add(id);
      }
    } else if (node.getClientRects().length) result.add(node.dataset.id);
  }
  return [...result];
}

export function renderListRows(state, name, rows, draw, options) {
  return state.listWindow?.rows(name, rows, draw, options) ?? rows.map(draw).join('');
}

const spacer = (region, edge, height) => {
  const id = region.id;
  return `<div data-key="window-${id}-${edge}" data-window-${edge}="${id}" aria-hidden="true"${height > 0 ? ` style="height:${height}px"` : ' hidden'}></div>`;
};

function rowHtml(region, index) {
  let html = region.html.get(index);
  if (html === undefined) {
    html = region.draw(region.items[index], index).replace(/^(\s*<[\w-]+)/, `$1 data-window-row="${index}"`);
    region.html.set(index, html);
  }
  return html;
}

function spanHtml(region, from, to) {
  let out = '';
  for (let i = from; i < to; i++) out += rowHtml(region, i);
  return out;
}

function shiftRows(region, from, to) {
  const { start, end } = region;
  const retained = Math.max(from, region.from) < Math.min(to, region.to);
  for (let node = start.nextSibling; node !== end;) {
    const next = node.nextSibling;
    const index = Number(node.dataset?.windowRow ?? -1);
    if (index < from || index >= to) node.remove();
    node = next;
  }
  if (retained && from < region.from) start.insertAdjacentHTML('afterend', spanHtml(region, from, region.from));
  if (!retained || to > region.to) end.insertAdjacentHTML('beforebegin', spanHtml(region, retained ? region.to : from, to));
}

function paddingOf(region, edge, index) {
  const { offsets, metrics } = region;
  const height = edge === 'start' ? offsets[index] : offsets[offsets.length - 1] - offsets[index];
  return height ? pixels(height - metrics.gap) : 0;
}

function setSpacer(element, height) {
  if (element.hidden !== !height) element.hidden = !height;
  const value = height ? `${height}px` : '';
  if (element.style.height !== value) element.style.height = value;
}

export function createListWindow(root, getScroller) {
  const saved = new Map();
  let active = new Map();
  let number = 0;
  let frame = 0;
  let settleEnd = 0;
  let dirty = true;
  let mounted = new Set();
  let watchedEdges = new Set();
  let edges = null;
  let edgeMargin = 0;
  let watchEdges = false;
  let warmCards = false;
  let idle = null;
  let scroller = null;
  let viewportHeight = 850;
  let scrollTop = 0;
  let scrollExtent = 0;
  let needsBind = false;
  const observed = new ResizeObserver(() => {
    dirty = true;
    schedule();
  });

  function schedule() {
    if (!frame) frame = requestAnimationFrame(() => {
      frame = 0;
      place();
    });
  }

  function visibleRegion(region) {
    return region.start?.isConnected && !region.start.closest('details:not([open])');
  }

  function elementsOf(region) {
    const elements = [];
    if (!region.start || !region.end) return elements;
    for (let node = region.start.nextElementSibling; node && node !== region.end; node = node.nextElementSibling) {
      if (node.matches(ROW)) elements.push(node);
    }
    return elements;
  }

  function locate(region, box, scroll) {
    const anchor = region.start.hidden ? region.start.nextElementSibling : region.start;
    const end = region.end;
    if (!anchor || (anchor === end && end.hidden)) return null;
    const at = anchor.getBoundingClientRect();
    if (at.height === 0 && (anchor !== region.start || !region.start.style.height)) return null;
    return at.top - box.top + scroll;
  }

  function measure(region, elements, width) {
    const { metrics } = region;
    if (width !== metrics.width) {
      metrics.width = width;
      metrics.sizes.clear();
    }
    if (!elements.length) return;
    const boxes = elements.map(element => ({ index: Number(element.dataset.windowRow), box: element.getBoundingClientRect() }));
    let columns = 1;
    for (let i = 1; i < boxes.length; i++) {
      if (Math.abs(boxes[i].box.top - boxes[i - 1].box.top) < 1) columns++;
      else break;
    }
    if (elements.length > columns || region.items.length <= columns) metrics.columns = columns;
    const tops = [...new Set(boxes.map(({ box }) => box.top))];
    const byTop = Map.groupBy(boxes, ({ box }) => box.top);
    for (let i = 0; i < tops.length; i++) {
      const band = byTop.get(tops[i]);
      const height = Math.max(...band.map(({ box }) => box.height));
      const gap = i + 1 < tops.length ? Math.max(0, tops[i + 1] - tops[i] - height) : metrics.gap;
      if (i + 1 < tops.length) metrics.gap = gap;
      for (const row of band) if (row.box.height) metrics.sizes.set(region.keys[row.index], row.box.height + gap);
    }
    region.offsets = rowOffsets(region.keys, metrics.sizes, metrics.estimate, metrics.columns);
  }

  function place() {
    const nextScroller = getScroller();
    const margin = warmCards ? CARD_EDGE_MARGIN : watchEdges ? EDGE_MARGIN : 0;
    const watch = nextScroller !== scroller || margin !== edgeMargin;
    if (nextScroller !== scroller) {
      if (scroller) {
        observed.unobserve(scroller);
        scroller.removeAttribute('data-windowed-list');
      }
      scroller = nextScroller;
      dirty = true;
      if (scroller) observed.observe(scroller);
    }
    if (watch) {
      edges?.disconnect();
      watchedEdges.clear();
      edgeMargin = margin;
      edges = scroller && margin > 0 && typeof IntersectionObserver !== 'undefined' ? new IntersectionObserver((entries) => {
        if (entries.some(({ target, isIntersecting }) => isIntersecting && !target.hidden)) schedule();
      }, { root: scroller, rootMargin: `${margin}px 0px` }) : null;
      observeEdges();
    }
    if (!scroller) return;
    scroller.toggleAttribute('data-windowed-list', active.size > 0);
    if (!active.size) return;
    const scroll = scroller.scrollTop;
    const extent = scroller.scrollHeight;
    dirty ||= extent !== scrollExtent;
    scrollExtent = extent;
    const box = dirty ? scroller.getBoundingClientRect() : null;
    if (box) {
      if (!box.height) return;
      viewportHeight = box.height;
    }
    const wasAtEnd = scroll > 0 && extent - scroller.clientHeight - scroll < 2;
    scrollTop = scroll;
    let correction = 0;
    const work = [];
    let hasAnchor = false;
    const edge = warmCards ? CARD_EDGE : watchEdges ? WATCHED_EDGE : EDGE;
    const overscan = warmCards ? CARD_OVERSCAN : OVERSCAN;
    for (const region of active.values()) {
      const before = region.offsets;
      if (box) {
        region.top = visibleRegion(region) ? locate(region, box, scroll) : null;
        if (region.top !== null) {
          measure(region, elementsOf(region), box.width);
          region.metrics.top = region.top;
        }
      }
      if (region.top === null || region.top === undefined) continue;
      const local = scroll - region.top;
      const offsets = region.offsets;
      if (!hasAnchor && local > 0) {
        const anchor = local >= before[before.length - 1]
          ? before.length - 1 : Math.max(0, boundary(before, local) - 1);
        correction += offsets[anchor] - before[anchor];
        hasAnchor = anchor < before.length - 1;
      }
      const columns = region.metrics.columns;
      const [neededFrom, neededTo] = windowRange(offsets, local - edge, local + viewportHeight + edge, columns);
      const [from, to] = neededFrom < neededTo && neededFrom >= region.from && neededTo <= region.to
        ? [region.from, region.to]
        : windowRange(offsets, local - overscan, local + viewportHeight + overscan, columns);
      work.push({ region, from, to });
    }
    dirty = false;
    let changed = false;
    for (const { region, from, to } of work) {
      const resized = from !== region.from || to !== region.to;
      if (resized) {
        changed = true;
        shiftRows(region, from, to);
        region.from = from;
        region.to = to;
        const keep = warmCards ? CARD_WARM_ROWS : 8;
        for (const index of region.html.keys()) if (index < from - keep || index >= to + keep) region.html.delete(index);
      }
      setSpacer(region.start, paddingOf(region, 'start', from));
      setSpacer(region.end, paddingOf(region, 'end', to));
    }
    if (Math.abs(correction) > 1) scroller.scrollTop = scroll + correction;
    if (changed) observeRows();
    warmAdjacentCards();
    if (wasAtEnd && (changed || Math.abs(correction) > 1)) {
      const list = scroller;
      const position = list.scrollTop;
      cancelAnimationFrame(settleEnd);
      settleEnd = requestAnimationFrame(() => {
        settleEnd = 0;
        if (scroller === list && Math.abs(list.scrollTop - position) < 2) list.scrollTop = list.scrollHeight;
      });
    }
  }

  function warmAdjacentCards() {
    if (!warmCards || idle !== null || typeof requestIdleCallback !== 'function') return;
    const jobs = [];
    for (const region of active.values()) {
      if (region.from === region.to) continue;
      for (let offset = 0; offset < CARD_WARM_ROWS; offset++) {
        for (const index of [region.to + offset, region.from - 1 - offset]) {
          if (index >= 0 && index < region.items.length && !region.html.has(index)) jobs.push({ region, index });
        }
      }
    }
    if (!jobs.length) return;
    idle = requestIdleCallback((deadline) => {
      idle = null;
      let index = 0;
      while (index < jobs.length && deadline.timeRemaining() > 2) {
        const job = jobs[index++];
        if (active.get(job.region.id) === job.region) rowHtml(job.region, job.index);
      }
      if (index < jobs.length) warmAdjacentCards();
    });
  }

  function observeRows() {
    const next = new Set([...active.values()].flatMap(elementsOf));
    for (const element of mounted) if (!next.has(element)) observed.unobserve(element);
    for (const element of next) if (!mounted.has(element)) observed.observe(element);
    mounted = next;
  }

  function observeEdges() {
    if (!edges) return;
    const next = new Set([...active.values()].flatMap(({ start, end }) => [start, end]).filter(Boolean));
    for (const element of watchedEdges) if (!next.has(element)) edges.unobserve(element);
    for (const element of next) if (!watchedEdges.has(element)) edges.observe(element);
    watchedEdges = next;
  }

  const onScroll = ({ target }) => {
    // When the browser can watch the spacers, only an edge approaching the viewport needs its window moved.
    if (!edges && target === scroller && active.size) schedule();
  };
  const onScrollEnd = ({ target }) => {
    if (edges && target === scroller && active.size) scrollTop = scroller.scrollTop;
  };
  const onDisclosure = ({ target }) => {
    if (!target.matches?.('details') || !active.size) return;
    dirty = true;
    schedule();
  };
  root.addEventListener('scroll', onScroll, { capture: true, passive: true });
  root.addEventListener('scrollend', onScrollEnd, { capture: true, passive: true });
  root.addEventListener('toggle', onDisclosure, true);

  return {
    draw(state, route, render, restoredScroll, { enabled = true, watchEdges: watch = false, warmCards: warm = false } = {}) {
      if (idle !== null) cancelIdleCallback(idle);
      idle = null;
      warmCards = warm;
      watchEdges = watch;
      let memory = saved.get(route);
      if (!memory) {
        memory = new Map();
        if (saved.size >= 8) saved.delete(saved.keys().next().value);
      } else saved.delete(route);
      saved.set(route, memory);
      active = new Map();
      needsBind = true;
      let predictedTop = 0;
      if (!enabled) return render(state);
      const isLong = state.visibleItems.length >= SHORT_LIST;
      const height = viewportHeight;
      const scroll = restoredScroll ?? (scroller?.isConnected ? scroller.scrollTop : scrollTop);
      const overscan = warmCards ? CARD_OVERSCAN : OVERSCAN;
      return render(new Proxy(state, { get(snapshot, key) {
        if (key !== 'listWindow') return snapshot[key];
        return { rows(name, items, draw, { keyOf = idOf, idsOf = idOf, estimate = 108 } = {}) {
          if (!items.length || (!isLong && items.length < SHORT_LIST)) return items.map(draw).join('');
          const keys = items.map(keyOf);
          let metrics = memory.get(name);
          if (!metrics) {
            metrics = { id: ++number, sizes: new Map(), columns: 1, estimate, gap: 0 };
            memory.set(name, metrics);
          }
          const offsets = rowOffsets(keys, metrics.sizes, estimate, metrics.columns);
          const top = metrics.top ?? predictedTop;
          predictedTop += offsets[offsets.length - 1];
          const range = windowRange(offsets, scroll - top - overscan, scroll - top + height + overscan, metrics.columns);
          const [from, to] = range;
          const region = { id: metrics.id, metrics, keys, ids: items.flatMap(idsOf).filter(Boolean), items, draw, offsets, from, to, html: new Map() };
          active.set(region.id, region);
          return spacer(region, 'start', paddingOf(region, 'start', from)) + spanHtml(region, from, to)
            + spacer(region, 'end', paddingOf(region, 'end', to));
        } };
      } }));
    },

    mounted() {
      if (!needsBind) return;
      needsBind = false;
      for (const start of root.querySelectorAll(START)) {
        const region = active.get(Number(start.dataset.windowStart));
        if (!region) continue;
        region.start = start;
        region.end = start.parentElement.querySelector(`[data-window-end="${region.id}"]`);
        regions.set(start, region);
      }
      observeRows();
      observeEdges();
      dirty = true;
      schedule();
    },

    reveal(id) {
      if (!id || !active.size) return;
      const region = [...active.values()].find(one => one.ids.includes(id));
      if (!region?.start) return;
      let disclosure = region.start.closest('details');
      while (disclosure) {
        if (!disclosure.open) disclosure.open = true;
        disclosure = disclosure.parentElement?.closest('details');
      }
      const visible = region.start.parentElement.querySelector(`[data-action="select-item"][data-id="${CSS.escape(id)}"]`);
      if (visible?.getClientRects().length) return;
      const list = getScroller();
      const box = list?.getBoundingClientRect();
      const keyIdx = region.keys.indexOf(id);
      const index = keyIdx >= 0
        ? keyIdx
        : region.items.findIndex((item) => (Array.isArray(item) ? item.some((one) => one?.id === id) : item?.id === id));
      const top = box && locate(region, box, list.scrollTop);
      if (top === null || top === undefined || index < 0) return;
      list.scrollTop = top + region.offsets[index] - box.height / 3;
      dirty = true;
      place();
    },

    stop() {
      if (frame) cancelAnimationFrame(frame);
      if (settleEnd) cancelAnimationFrame(settleEnd);
      if (idle !== null) cancelIdleCallback(idle);
      observed.disconnect();
      edges?.disconnect();
      watchedEdges.clear();
      root.removeEventListener('scroll', onScroll, true);
      root.removeEventListener('scrollend', onScrollEnd, true);
      root.removeEventListener('toggle', onDisclosure, true);
      scroller?.removeAttribute('data-windowed-list');
      saved.clear();
      active.clear();
    },
  };
}
