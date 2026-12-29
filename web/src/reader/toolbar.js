import { PHONE } from '../shared/widths.js';

// Lower priorities move into More actions first. Ties fold from the end.
const PRIORITY = { done: 100, 'mail-archive-message': 100, save: 90, 'mail-newsletter-save': 90, 'open-ask': 85, 'summarise-item': 70 };
const priority = (button) => Number(button.dataset.toolbarPriority ?? PRIORITY[button.dataset.action] ?? 10);
export const overflowTrigger = '[data-menu="item"]';
const replyChoice = '[data-mail-reply-choice]';
const splitReply = '[data-mail-reply-menu]';

export function followReaderToolbar(root) {
  let bar;
  let frame = null;
  let fittedWidth = 0;
  let fittedViewport = 0;
  // This observer also reports height changes. An unchanged width leaves the existing action layout in place.
  const observer = new ResizeObserver(([entry]) => {
    if (entry.target !== bar) return;
    const width = entry.borderBoxSize?.[0]?.inlineSize ?? bar.offsetWidth;
    if (Math.round(width) !== fittedWidth || window.innerWidth !== fittedViewport) fit();
  });
  function schedule() {
    if (frame !== null) return;
    frame = requestAnimationFrame(() => {
      frame = null;
      fit();
    });
  }
  root.ownerDocument.fonts?.ready.then(schedule);

  function fit() {
    if (!bar?.clientWidth) return;
    fittedWidth = bar.offsetWidth;
    fittedViewport = window.innerWidth;
    const trigger = bar.querySelector(overflowTrigger);
    if (!trigger) return;
    const focused = document.activeElement;
    const buttons = [...bar.children].filter((child) => child instanceof HTMLButtonElement);
    const split = buttons.find((button) => button.matches(splitReply));
    const replies = buttons.filter((button) => button.matches(replyChoice));
    // Folded on purpose: always in More actions, never on the bar.
    const folded = buttons.filter((button) => button.hasAttribute('data-toolbar-folded'));
    for (const button of folded) button.setAttribute('data-overflowed', '');
    // What is kept from 761 px only folds like any other on a phone.
    const kept = window.innerWidth > PHONE ? '[data-toolbar-keep]' : '[data-toolbar-keep]:not([data-toolbar-keep="wide"])';
    const candidates = buttons.filter((button) => button !== trigger && !folded.includes(button) && !button.matches('.back, ' + kept + ', ' + replyChoice + ', ' + splitReply));
    for (const button of [...candidates, ...replies]) button.removeAttribute('data-overflowed');
    for (const button of buttons) button.removeAttribute('data-toolbar-compact');
    split?.setAttribute('data-overflowed', '');

    const gap = parseFloat(getComputedStyle(bar).columnGap) || 0;
    const widthOf = (child) => child.getBoundingClientRect().width + gap;
    const widths = new Map();
    let used = -gap;
    for (const child of bar.children) {
      if (!child.getClientRects().length) continue;
      const width = widthOf(child);
      widths.set(child, width);
      used += width;
    }
    const fits = () => used <= bar.clientWidth + 0.5;
    const fold = (button) => {
      used -= widths.get(button) ?? gap;
      button.setAttribute('data-overflowed', '');
    };

    if (split && !fits()) {
      for (const button of replies) fold(button);
      split.removeAttribute('data-overflowed');
      used += widthOf(split) + (parseFloat(getComputedStyle(split).marginInlineStart) || 0);
    }

    const order = candidates.filter((button) => widths.has(button)).reverse().sort((a, b) => priority(a) - priority(b));
    for (const button of order) {
      if (fits()) break;
      if (button.hasAttribute('data-overflowed')) continue;
      const group = button.dataset.toolbarGroup;
      const members = group ? order.filter((one) => one.dataset.toolbarGroup === group) : [button];
      for (const member of members) fold(member);
    }
    // Nothing else can leave the row, and it is still too wide: what can do without its word does.
    for (const button of buttons.filter((one) => one.matches('[data-toolbar-compacts]:not([data-overflowed])'))) {
      if (fits()) break;
      used -= widths.get(button) ?? gap;
      button.setAttribute('data-toolbar-compact', '');
      used += widthOf(button);
    }
    // More and Less like this live in ··· now, so a choice made there marks ··· too (data-felt).
    trigger.toggleAttribute('data-active-overflow', trigger.hasAttribute('data-felt') || [...candidates, ...folded].some((button) =>
      button.hasAttribute('data-overflowed') && button.getAttribute('aria-pressed') === 'true'));
    if (focused?.hasAttribute('data-overflowed')) {
      const focus = replies.includes(focused) ? split : focused === split ? replies[0] : trigger;
      focus?.focus({ preventScroll: true });
    }
  }

  return () => {
    const current = root.querySelector('[data-reader-toolbar]');
    if (current !== bar) {
      observer.disconnect();
      fittedWidth = 0;
      bar = current;
      if (bar) observer.observe(bar, { box: 'border-box' });
    }
    schedule();
  };
}

export function overflowEntries(trigger, openSubmenu, runAction, { reply = false } = {}) {
  const toolbar = trigger.closest('[data-reader-toolbar]');
  return [...(toolbar?.querySelectorAll(':scope > [data-overflowed]') || [])]
    .filter((button) => !button.disabled && !button.matches(splitReply) && button.matches(replyChoice) === reply)
    .map((button) => ({
      action: button.dataset.action,
      menu: button.dataset.menu,
      label: button.dataset.toolbarLabel || button.getAttribute('aria-label') || button.textContent.trim(),
      icon: button.dataset.toolbarIcon,
      key: button.dataset.toolbarKey,
      ...(button.hasAttribute('aria-pressed') ? { isOn: button.getAttribute('aria-pressed') === 'true', isToggle: true } : {}),
      onPress: (event) => button.dataset.menu ? openSubmenu?.(button.dataset.menu) : runAction?.(button, event),
    }));
}
