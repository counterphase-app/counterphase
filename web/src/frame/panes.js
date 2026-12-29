import { resolveThemeStorage } from '../shared/storage.js';
import { isNarrow } from '../shared/widths.js';

const WIDTHS_KEY = 'counterphase.web.pane-widths.v1';
const PANES = {
  list: { label: 'List width', max: 760, direction: 1 },
  panel: { label: 'Side panel width', min: 320, max: 620, direction: -1 },
};
const CONTENT_MIN = 320;
const MAIL_READER_MIN = 400;
const COMPACT_LIST_MIN = 280;
const DESIGNED_FEED_LIST_MIN = 420;
const DESIGNED_MAIL_LIST_MIN = 380;
// Designed reader (.rd) carries 16 px left + 28 px right margin inside the middle grid track.
const DESIGNED_READER_GUTTER = 44;
// Match the desktop fold in shell.css.
// The list folds below 1020 pixels with the panel open (frame/shell.css); the panel may be dragged narrower than 340.
const PANEL_SPLIT_MIN = COMPACT_LIST_MIN + MAIL_READER_MIN + 340;
const clamp = (value, min, max) => Math.min(Math.max(min, Math.round(value)), max);

export function renderPaneHandle(name) {
  if (!Object.hasOwn(PANES, name)) return '';
  return `<div class="pane-handle" data-pane="${name}" role="separator" tabindex="0" aria-orientation="vertical"
    aria-label="${PANES[name].label}" aria-controls="pane-${name}" aria-keyshortcuts="ArrowLeft ArrowRight Home End Enter"
    title="Drag to resize. Double-click to reset." hidden></div>`;
}

function readWidths(storage) {
  try {
    const saved = JSON.parse(storage?.getItem(WIDTHS_KEY));
    return Object.fromEntries(Object.keys(PANES).filter((name) => Number.isFinite(saved?.[name])).map((name) => [name, saved[name]]));
  } catch {
    return {};
  }
}

export function bindPaneWidths(root) {
  const storage = resolveThemeStorage();
  const preferred = readWidths(storage);
  const handles = [...root.querySelectorAll('.pane-handle')];
  const listeners = new AbortController();
  const { signal } = listeners;
  let sizes = {};
  let observedWidth = 0;
  let drag;

  function save(name) {
    try {
      const saved = readWidths(storage);
      if (Object.hasOwn(preferred, name)) saved[name] = preferred[name];
      else delete saved[name];
      storage?.setItem(WIDTHS_KEY, JSON.stringify(saved));
    } catch {
      // Keep the widths for this page when storage is unavailable.
    }
  }

  function sync() {
    sizes = measure();
    if (drag && (!sizes[drag.name] || drag.handle.closest('[inert]'))) {
      endDrag(false);
      sizes = measure();
    }
    for (const handle of handles) {
      const name = handle.dataset.pane;
      const size = sizes[name];
      handle.hidden = !size;
      if (size) {
        root.style.setProperty(`--pane-${name}`, `${size.width}px`);
        handle.setAttribute('aria-valuemin', size.min);
        handle.setAttribute('aria-valuemax', size.max);
        handle.setAttribute('aria-valuenow', size.width);
        handle.setAttribute('aria-valuetext', `${size.width} pixels`);
      } else {
        root.style.removeProperty(`--pane-${name}`);
      }
    }
  }

  function measure() {
    if (isNarrow() || root.dataset.ask === 'wide') return {};
    const width = observedWidth;
    if (!width) return {};
    const middle = window.matchMedia('(max-width: 1179px)').matches;
    const open = root.dataset.panel === 'open' && Boolean(root.querySelector('.panel'));
    const list = root.querySelector('.feed-col.is-list');
    const split = !(open && width < PANEL_SPLIT_MIN) && list && root.querySelector('.detail-col')
      && root.dataset.place !== 'brief' && ['list', 'priority'].includes(root.dataset.feedLook);
    const designedOpen = open && root.hasAttribute('data-design-route') && !middle;
    // With the panel open the designed list keeps a usable width (Marc, Test 7): the reader gives way first.
    const listMin = split ? (designedOpen ? (root.dataset.place === 'mail' ? DESIGNED_MAIL_LIST_MIN : DESIGNED_FEED_LIST_MIN) : middle ? COMPACT_LIST_MIN : open ? 300 : 330) : 0;
    const contentMin = (open && root.dataset.place === 'mail' ? MAIL_READER_MIN : CONTENT_MIN) + (designedOpen && split ? DESIGNED_READER_GUTTER : 0);
    // Design (g): the panel opens 360 wide; closed, the designed app keeps no strip at the edge.
    const designed = root.hasAttribute('data-design-route');
    const panelDefault = open ? (designed ? 360 : 432) : root.dataset.rail === 'hidden' ? 0 : 56;
    const panelMin = designed ? 340 : PANES.panel.min;
    const panelCap = designed ? Math.max(panelMin, Math.round(width * 0.45)) : PANES.panel.max;
    const result = {};

    function fit(name, fallback, min, available, cap = PANES[name].max) {
      const max = Math.max(min, Math.min(cap, available));
      const wanted = drag?.name === name ? drag.width : preferred[name];
      const width = clamp(wanted ?? fallback, min, max);
      result[name] = { min, max, width };
      return width;
    }

    const panel = open ? fit('panel', panelDefault, panelMin, width - listMin - contentMin, panelCap) : panelDefault;
    const content = width - panel;
    if (split) {
      const proportional = content * (middle ? 0.36 : open ? 0.37 : 0.41);
      const place = root.dataset.place;
      // With the panel open the designed list keeps a usable width (Feed/Library 420 to 480, Mail 380 to 440) and the reader gives way first.
      const redesigned = place === 'mail' ? (open ? (designed ? clamp(width * 0.3, DESIGNED_MAIL_LIST_MIN, 440) : 384) : 424)
        : ['feed', 'saved'].includes(place) ? (open ? (designed ? clamp(width * 0.32, DESIGNED_FEED_LIST_MIN, 480) : Math.min(470, width * 0.34)) : Math.min(600, width * 5 / 12)) : proportional;
      fit('list', middle ? Math.min(proportional, redesigned) : redesigned, listMin, content - contentMin);
    }
    return result;
  }

  function endDrag(commit) {
    const { handle, id, name, start, width: wanted } = drag;
    const width = sizes[name]?.width;
    drag = null;
    root.removeAttribute('data-pane-resizing');
    if (handle.hasPointerCapture(id)) handle.releasePointerCapture(id);
    if (commit && wanted !== start && width !== undefined && width !== start) {
      preferred[name] = width;
      save(name);
    }
  }

  for (const handle of handles) {
    const name = handle.dataset.pane;
    const { direction } = PANES[name];
    const reset = () => {
      delete preferred[name];
      save(name);
      sync();
    };

    handle.addEventListener('pointerdown', (event) => {
      if (drag || event.button !== 0 || !event.isPrimary || !sizes[name]) return;
      event.preventDefault();
      const start = sizes[name].width;
      handle.setPointerCapture(event.pointerId);
      drag = { handle, name, id: event.pointerId, x: event.clientX, start, width: start };
      root.setAttribute('data-pane-resizing', '');
    }, { signal });
    handle.addEventListener('pointermove', (event) => {
      if (drag?.id !== event.pointerId) return;
      drag.width = drag.start + direction * (event.clientX - drag.x);
      sync();
    }, { signal });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      handle.addEventListener(type, (event) => {
        if (drag?.id !== event.pointerId) return;
        endDrag(type === 'pointerup');
        sync();
      }, { signal });
    }
    handle.addEventListener('dblclick', reset, { signal });
    handle.addEventListener('keydown', (event) => {
      if (!sizes[name] || event.metaKey || event.ctrlKey || event.altKey) return;
      const { min, max, width } = sizes[name];
      const step = direction * (event.shiftKey ? 48 : 12);
      const next = { ArrowLeft: width - step, ArrowRight: width + step, Home: min, End: max };
      if (event.key !== 'Enter' && !Object.hasOwn(next, event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Enter') return reset();
      const wanted = clamp(next[event.key], min, max);
      if (wanted === width) return;
      preferred[name] = wanted;
      save(name);
      sync();
    }, { signal });
  }

  const resize = new ResizeObserver(() => {
    observedWidth = root.clientWidth;
    sync();
  });
  resize.observe(root);
  return {
    sync,
    stop() {
      listeners.abort();
      resize.disconnect();
      if (drag) endDrag(false);
    },
  };
}
