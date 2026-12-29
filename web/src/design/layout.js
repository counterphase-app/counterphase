/** The layouts shared by the reference previews and the browser app. */
export function renderDesignList({ label, controls, rows, feed = false }) {
  return `<section class="lp${feed ? ' feed' : ''}" aria-label="${label}">${controls}<div class="lst sc">${rows}</div></section>`;
}

export function renderDesignMemo({ heading, content, day = false }) {
  return `<main class="page"><div class="memo sc"><div class="in${day ? ' dayw' : ''}">${heading}${content}</div></div></main>`;
}

export function renderDesignDayColumns({ schedule, priorities }) {
  if (!schedule && !priorities) return '';
  const left = schedule ? `<div class="dgl">${schedule}</div>` : '';
  const right = priorities ? `<div class="dgr">${priorities}</div>` : '';
  return `<div class="dg4">${left}${right}</div>`;
}
