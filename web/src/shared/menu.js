import { escapeHtml } from './html.js';
import { iconSvg } from './icons.js';
import { morph } from './morph.js';

/**
 * One shared menu for the whole page, with optional side submenus, type-ahead, keyboard navigation,
 * and automatic height capping so it never overflows the window. It stands outside morphed DOM
 * regions so background updates never close it.
 *
 * @typedef {{
 *   label: string,
 *   note?: string,
 *   swatch?: string,
 *   title?: string,
 *   isOneLineNote?: boolean,
 *   icon?: string,
 *   key?: string,
 *   isOn?: boolean,
 *   isToggle?: boolean,
 *   isDim?: boolean,
 *   isOff?: boolean,
 *   heading?: string,
 *   act?: () => void,
 *   onPress?: (event: MouseEvent) => void,
 *   submenu?: MenuEntry[] | (() => MenuEntry[]),
 *   submenuLabel?: string,
 *   submenuText?: string[],
 * } | null} MenuEntry   Null draws a divider line
 */

/** @type {{ anchor: HTMLElement, levels: { menu: HTMLElement, parentButton: HTMLButtonElement | null, entries: MenuEntry[] }[], stop: AbortController, hoverTimer: any } | null} */
let open = null;

const TYPEAHEAD_MS = 600;
const HOVER_CLOSE_MS = 140;

function renderEntriesHtml(entries, text = [], depth = 0) {
  const intro = text.length ? `<div class="pop-text" id="pop-text-${depth}">${text.map((line) => `<p>${escapeHtml(line)}</p>`).join('')}</div>` : '';
  return intro + entries
    .map((entry, index) => {
      if (!entry) return '<hr>';
      // The name of a group of entries. It can't be pressed.
      if (entry.heading) return `<p class="pop-head" role="presentation">${escapeHtml(entry.heading)}</p>`;
      // Entries with the same `segment` stand in one line, behind its name.
      if (entry.segment) {
        const start = entries[index - 1]?.segment === entry.segment ? '' : `<div class="pop-seg" role="group" aria-label="${escapeHtml(entry.segment)}"><i aria-hidden="true">${escapeHtml(entry.segment)}:</i>`;
        const end = entries[index + 1]?.segment === entry.segment ? '' : '</div>';
        return `${start}<button type="button" role="menuitemradio" aria-checked="${Boolean(entry.isOn)}"${entry.title ? ` title="${escapeHtml(entry.title)}"` : ''} data-index="${index}">${escapeHtml(entry.label)}</button>${end}`;
      }
      const hasSub = Boolean(entry.submenu);
      const classes = [entry.isDim && 'is-dim', hasSub && 'has-submenu'].filter(Boolean).join(' ');
      const roleAttr = hasSub ? 'menuitem' : entry.isToggle ? 'menuitemcheckbox' : 'isOn' in entry ? 'menuitemradio' : 'menuitem';
      const checkedAttr = !hasSub && 'isOn' in entry ? ` aria-checked="${Boolean(entry.isOn)}"` : '';
      const subAttr = hasSub ? ' aria-haspopup="menu" aria-expanded="false"' : '';
      return `<button type="button"${classes ? ` class="${classes}"` : ''}${entry.title ? ` title="${escapeHtml(entry.title)}"` : ''} role="${roleAttr}"${checkedAttr}${subAttr}${entry.isOff ? ' disabled' : ''} data-index="${index}">
        ${entry.swatch ? `<i class="palette-sample" data-theme="${escapeHtml(entry.swatch)}" aria-hidden="true"></i>` : entry.icon ? iconSvg(entry.icon, 16) : ''}<span><b>${escapeHtml(entry.label)}</b>${entry.note ? `<em${entry.isOneLineNote ? ' class="is-one-line"' : ''}>${escapeHtml(entry.note)}</em>` : ''}</span>${!hasSub && entry.isOn ? iconSvg('check', 15) : ''}${entry.key ? `<kbd>${escapeHtml(entry.key)}</kbd>` : ''}${hasSub ? `<span class="pop-chevron" aria-hidden="true">${iconSvg('forward', 14)}</span>` : ''}
      </button>`;
    })
    .join('');
}

function resolveSubmenu(entry) {
  const raw = typeof entry?.submenu === 'function' ? entry.submenu() : entry?.submenu;
  return Array.isArray(raw) ? raw.filter((one) => one !== false && one !== undefined) : [];
}

/** @param {HTMLElement} anchor @param {MenuEntry[]} entries @param {string} label @param {string[]} [text]   Stands above the entries @param {{ align?: 'left' | 'right', content?: string, role?: string, watch?: (update: (next: { entries: MenuEntry[], content: string }) => void) => (() => void) }} [options] */
export function openMenu(anchor, entries, label, text = [], { align = 'left', content, role = 'menu', watch } = {}) {
  const isSame = open?.anchor === anchor;
  closeMenu();
  if (isSame) return;

  const stop = new AbortController();
  const { signal } = stop;
  const state = { anchor, levels: [], stop, hoverTimer: null };
  open = state;

  function clearHoverTimer() {
    if (state.hoverTimer) {
      clearTimeout(state.hoverTimer);
      state.hoverTimer = null;
    }
  }

  function closeFrom(depth) {
    clearHoverTimer();
    while (state.levels.length > depth) {
      const removed = state.levels.pop();
      removed.parentButton?.setAttribute('aria-expanded', 'false');
      removed.menu.remove();
    }
  }

  function mountLevel(levelEntries, levelLabel, levelText, depth, parentButton = null, levelContent = undefined) {
    closeFrom(depth);
    const menu = document.createElement('div');
    menu.className = levelContent ? 'design-popover' : depth > 0 ? 'pop pop-sub' : 'pop';
    menu.setAttribute('role', depth === 0 ? role : 'menu');
    menu.setAttribute('aria-label', levelLabel);
    menu.dataset.menuLevel = String(depth);
    if (levelText.length) menu.setAttribute('aria-describedby', `pop-text-${depth}`);
    menu.innerHTML = levelContent ?? renderEntriesHtml(levelEntries, levelText, depth);

    if (depth === 0) {
      const mark = anchor.querySelector('.profile-initial');
      if (mark) {
        menu.classList.add('profile-popover');
        menu.querySelector('.pop-text')?.prepend(mark.cloneNode(true));
        const samples = menu.querySelectorAll('button:has(.palette-sample)');
        if (samples.length) {
          const group = document.createElement('div');
          group.className = 'palette-choices';
          group.setAttribute('role', 'group');
          group.setAttribute('aria-label', 'Theme');
          samples[0].before(group);
          group.append(...samples);
        }
      }
    }

    document.body.append(menu);
    let dir = 'right';
    if (depth === 0) place(menu, anchor, align);
    else dir = placeSubmenu(menu, parentButton, state.levels[depth - 1]?.dir || 'right');

    if (parentButton) parentButton.setAttribute('aria-expanded', 'true');
    const level = { menu, parentButton, entries: levelEntries, dir };
    state.levels.push(level);

    const buttons = () => [...menu.querySelectorAll('button:not(:disabled)')];
    let typeBuffer = '';
    let typeTimer = null;

    function openSub(button, focusFirst) {
      const entry = level.entries[button.dataset.index];
      if (!entry?.submenu) return false;
      const children = resolveSubmenu(entry);
      if (!children.length) return false;
      // Already open for this exact button.
      if (state.levels[depth + 1]?.parentButton === button) {
        if (focusFirst) state.levels[depth + 1].menu.querySelector('button')?.focus({ preventScroll: true });
        return true;
      }
      const subLabel = entry.submenuLabel || entry.label.replace(/…$/, '');
      const sub = mountLevel(children, subLabel, entry.submenuText || [], depth + 1, button);
      if (focusFirst) sub.menu.querySelector('button')?.focus({ preventScroll: true });
      return true;
    }

    menu.addEventListener('pointerenter', () => clearHoverTimer(), { signal });

    menu.addEventListener('pointerover', (event) => {
      // A finger does not hover. Opened here, the submenu would lie under it on a phone and take the same tap.
      if (event.pointerType === 'touch') return;
      const button = event.target.closest('button');
      if (!button || !menu.contains(button)) return;
      clearHoverTimer();
      const entry = level.entries[button.dataset.index];
      if (entry?.submenu) {
        openSub(button, false);
      } else if (state.levels.length > depth + 1) {
        state.hoverTimer = setTimeout(() => {
          if (open === state) closeFrom(depth + 1);
        }, HOVER_CLOSE_MS);
      }
    }, { signal });

    menu.addEventListener('click', (event) => {
      const button = event.target.closest('button');
      if (!button || !menu.contains(button)) return;
      const entry = level.entries[button.dataset.index];
      if (entry?.submenu) {
        event.stopPropagation();
        openSub(button, event.detail === 0);
        return;
      }
      closeMenu();
      if (entry?.onPress) entry.onPress(event);
      else entry?.act?.();
    }, { signal });

    menu.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (depth === 0 && role === 'dialog') {
        if (event.key === 'Escape') {
          event.preventDefault();
          closeMenu();
        }
        if (event.key === 'Tab') {
          const controls = [...menu.querySelectorAll('summary, button:not(:disabled)')].filter((control) => control.getClientRects().length);
          const first = controls[0];
          const last = controls.at(-1);
          if (document.activeElement === (event.shiftKey ? first : last)) {
            event.preventDefault();
            (event.shiftKey ? last : first)?.focus();
          }
        }
        return;
      }

      const list = buttons();
      if (!list.length) return;
      const active = document.activeElement;
      const at = list.indexOf(active);
      const entry = at >= 0 ? level.entries[list[at].dataset.index] : null;

      if (event.key === 'Escape') {
        event.preventDefault();
        if (depth > 0) {
          const parent = level.parentButton;
          closeFrom(depth);
          parent?.focus({ preventScroll: true });
        } else {
          closeMenu();
        }
        return;
      }
      if (event.key === 'Tab') {
        event.preventDefault();
        closeMenu();
        return;
      }
      if (event.key === 'ArrowLeft' && !active?.closest('.palette-choices, .pals')) {
        if (depth > 0) {
          event.preventDefault();
          const parent = level.parentButton;
          closeFrom(depth);
          parent?.focus({ preventScroll: true });
        }
        return;
      }
      if ((event.key === 'ArrowRight' || event.key === 'Enter' || event.key === ' ') && entry?.submenu && !active?.closest('.palette-choices, .pals')) {
        event.preventDefault();
        openSub(list[at], true);
        return;
      }

      const horizontal = active?.closest('.palette-choices, .pals') ? { ArrowRight: at + 1, ArrowLeft: at - 1 } : {};
      const nav = { ...horizontal, ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: -1 }[event.key];
      if (nav !== undefined) {
        event.preventDefault();
        const target = list.at(nav % list.length);
        target?.focus();
        if (state.levels.length > depth + 1 && state.levels[depth + 1].parentButton !== target) {
          closeFrom(depth + 1);
        }
        return;
      }

      // Type-ahead (with j/k fallback when no menu label begins with j or k).
      if (event.key.length === 1 && !event.metaKey && !event.ctrlKey && !event.altKey && event.key !== ' ') {
        const ch = event.key.toLowerCase();
        clearTimeout(typeTimer);
        const repeated = typeBuffer === ch;
        const query = repeated ? ch : typeBuffer + ch;
        const labelOf = (btn) => (btn.querySelector('b')?.textContent || btn.textContent || '').trim().toLowerCase();
        const findMatch = (prefix, startAfter = -1) => {
          for (let i = 1; i <= list.length; i += 1) {
            const idx = (startAfter + i) % list.length;
            if (labelOf(list[idx]).startsWith(prefix)) return list[idx];
          }
          return null;
        };
        let match = repeated ? findMatch(ch, at) : findMatch(query, Math.max(-1, at - 1));
        if (!match && query.length > 1) match = findMatch(ch, at);
        if (match) {
          event.preventDefault();
          typeBuffer = repeated ? ch : query;
          typeTimer = setTimeout(() => { typeBuffer = ''; }, TYPEAHEAD_MS);
          match.focus();
          if (state.levels.length > depth + 1 && state.levels[depth + 1].parentButton !== match) {
            closeFrom(depth + 1);
          }
          return;
        }
        if (ch === 'j' || ch === 'k') {
          event.preventDefault();
          const step = ch === 'j' ? at + 1 : at - 1;
          const target = list.at(step % list.length);
          target?.focus();
          if (state.levels.length > depth + 1 && state.levels[depth + 1].parentButton !== target) {
            closeFrom(depth + 1);
          }
        }
      }
    }, { signal });

    return level;
  }

  const rootLevel = mountLevel(entries, label, text, 0, null, content);
  anchor.setAttribute('aria-expanded', 'true');

  document.addEventListener('pointerdown', (event) => {
    const insideAny = state.levels.some(({ menu }) => menu.contains(event.target));
    if (!insideAny && !anchor.contains(event.target)) closeMenu(role === 'dialog');
  }, { capture: true, signal });
  window.addEventListener('resize', () => closeMenu(false), { signal });

  if (watch) {
    const unsubscribe = watch((next) => {
      if (!anchor.isConnected) return closeMenu(false);
      rootLevel.entries = next.entries;
      if (content === next.content) return;
      content = next.content;
      const before = document.activeElement;
      morph(rootLevel.menu, content);
      if (before && !before.isConnected) rootLevel.menu.querySelector('summary, button')?.focus({ preventScroll: true });
    });
    signal.addEventListener('abort', unsubscribe, { once: true });
  }

  const rootButtons = [...rootLevel.menu.querySelectorAll('button:not(:disabled)')];
  (role === 'dialog'
    ? rootLevel.menu.querySelector('summary, button')
    : rootButtons.find((button) => button.getAttribute('aria-checked') === 'true') || rootButtons[0])?.focus({ preventScroll: true });
}

/**
 * A small window that stays open while its buttons are used. It closes like a menu.
 * @param {HTMLElement} anchor @param {string} label @param {string} name   Its class
 * @param {() => string} draw   @param {(control: HTMLButtonElement | HTMLInputElement) => void} press   A slider tells each step
 */
export function openPopover(anchor, label, name, draw, press) {
  const isSame = open?.anchor === anchor;
  closeMenu();
  if (isSame) return;
  const menu = document.createElement('div');
  menu.className = `pop ${name}`;
  menu.setAttribute('role', 'dialog');
  menu.setAttribute('aria-label', label);
  menu.innerHTML = draw();
  document.body.append(menu);
  place(menu, anchor);
  anchor.setAttribute('aria-expanded', 'true');
  const stop = new AbortController();
  open = { anchor, levels: [{ menu, parentButton: null, entries: [] }], stop, hoverTimer: null };
  const buttons = () => [...menu.querySelectorAll('button, input')];
  menu.addEventListener('input', (event) => press(event.target));
  menu.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    const at = buttons().indexOf(button);
    press(button);
    menu.innerHTML = draw();
    const next = buttons()[at];
    (next?.disabled ? buttons().find((one) => !one.disabled) : next)?.focus({ preventScroll: true });
  });
  menu.addEventListener('keydown', (event) => {
    event.stopPropagation();
    const usable = buttons().filter((button) => !button.disabled);
    const at = usable.indexOf(document.activeElement);
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1, Tab: event.shiftKey ? -1 : 1 }[event.key];
    if (event.key === 'Escape') {
      event.preventDefault();
      closeMenu();
    } else if (step && !(event.key.startsWith('Arrow') && event.target.matches('input[type="range"]'))) {
      event.preventDefault();
      usable.at((at + step) % usable.length).focus();
    }
  });
  const { signal } = stop;
  document.addEventListener('pointerdown', (event) => !menu.contains(event.target) && !anchor.contains(event.target) && closeMenu(false), { capture: true, signal });
  window.addEventListener('resize', () => closeMenu(false), { signal });
  buttons().find((button) => !button.disabled)?.focus({ preventScroll: true });
}

export function closeMenu(givesFocusBack = true) {
  if (!open) return false;
  const { anchor, levels, stop, hoverTimer } = open;
  open = null;
  if (hoverTimer) clearTimeout(hoverTimer);
  stop.abort();
  for (const { menu, parentButton } of levels) {
    parentButton?.setAttribute('aria-expanded', 'false');
    menu.remove();
  }
  anchor.setAttribute('aria-expanded', 'false');
  if (givesFocusBack && anchor.isConnected) anchor.focus({ preventScroll: true });
  return true;
}

/** Below what opened it, or above when there is no room. Always capped to the viewport height. */
function place(menu, anchor, align = 'left') {
  const gap = 6;
  const edge = 10;
  const maxHeight = Math.max(120, window.innerHeight - edge * 2);
  menu.style.top = '0px';
  menu.style.left = '0px';
  menu.style.maxHeight = `${maxHeight}px`;
  const from = anchor.getBoundingClientRect();
  const width = menu.offsetWidth;
  const clampedH = Math.min(menu.scrollHeight, maxHeight);
  const left = align === 'right' || from.left + width > window.innerWidth - edge ? from.right - width : from.left;
  menu.style.left = `${Math.max(edge, Math.min(left, window.innerWidth - width - edge))}px`;
  const fitsBelow = from.bottom + gap + clampedH <= window.innerHeight - edge;
  const fitsAbove = from.top - gap - clampedH >= edge;
  const top = fitsBelow
    ? from.bottom + gap
    : fitsAbove
      ? from.top - gap - clampedH
      : Math.max(edge, window.innerHeight - edge - clampedH);
  menu.style.top = `${top}px`;
  const room = Math.max(120, window.innerHeight - top - edge);
  menu.style.maxHeight = `${Math.min(maxHeight, room)}px`;
  menu.style.setProperty('--pop-room', `${room}px`);
}

/** Beside its parent menu row (preferring the same horizontal direction as its parent), clamped inside the viewport. */
function placeSubmenu(sub, parentButton, preferredDir = 'right') {
  const gap = 4;
  const edge = 10;
  const maxHeight = Math.max(120, window.innerHeight - edge * 2);
  sub.style.top = '0px';
  sub.style.left = '0px';
  sub.style.maxHeight = `${maxHeight}px`;
  const from = parentButton.getBoundingClientRect();
  const width = sub.offsetWidth;
  const clampedH = Math.min(sub.scrollHeight, maxHeight);
  const fitsRight = from.right + gap + width <= window.innerWidth - edge;
  const fitsLeft = from.left - gap - width >= edge;
  const dir = preferredDir === 'left'
    ? (fitsLeft ? 'left' : fitsRight ? 'right' : 'left')
    : (fitsRight ? 'right' : fitsLeft ? 'left' : 'right');
  const left = dir === 'right' ? from.right + gap : from.left - gap - width;
  sub.style.left = `${Math.max(edge, Math.min(left, window.innerWidth - width - edge))}px`;
  const top = Math.max(edge, Math.min(from.top - 6, window.innerHeight - edge - clampedH));
  sub.style.top = `${top}px`;
  const room = Math.max(120, window.innerHeight - top - edge);
  sub.style.maxHeight = `${Math.min(maxHeight, room)}px`;
  sub.style.setProperty('--pop-room', `${room}px`);
  return dir;
}
