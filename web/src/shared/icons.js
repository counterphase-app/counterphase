/**
 * Crisp inline SVG icons inspired by Counterphase's macOS SF Symbols and brand mark.
 * Zero external icon fonts or image requests.
 */

/** Stands beside the name until Counterphase is no longer a beta. */
export const betaMark = '<span class="beta-mark">Beta</span>';

export function brandMarkSvg(size = 20) {
  return `<svg class="brand-mark" width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true">
    <line x1="14.2" y1="3.5" x2="9.8" y2="20.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" opacity="0.85"/>
    <rect x="3.5" y="9.5" width="2" height="5" rx="1" fill="var(--voice)"/>
    <rect x="7" y="7" width="2" height="10" rx="1" fill="var(--voice)"/>
    <rect x="10.5" y="5" width="2" height="14" rx="1" fill="var(--voice)"/>
    <rect x="14" y="5" width="2" height="14" rx="1" fill="var(--world)"/>
    <rect x="17.5" y="7" width="2" height="10" rx="1" fill="var(--world)"/>
    <rect x="20.5" y="9.5" width="2" height="5" rx="1" fill="var(--world)"/>
  </svg>`;
}

export function voiceWaveSvg(size = 15) {
  return `<svg class="voice-mark" width="${size}" height="${size}" viewBox="0 0 20 20" aria-hidden="true">
    <rect x="2.5" y="8" width="1.8" height="4" rx="0.9" fill="currentColor"/>
    <rect x="6" y="5.5" width="1.8" height="9" rx="0.9" fill="currentColor"/>
    <rect x="9.5" y="3.5" width="1.8" height="13" rx="0.9" fill="currentColor"/>
    <rect x="13" y="5.5" width="1.8" height="9" rx="0.9" fill="currentColor"/>
    <rect x="16.2" y="8" width="1.8" height="4" rx="0.9" fill="currentColor"/>
  </svg>`;
}

const PATHS = {
  brief:
    '<path d="M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4"/>',
  addBrief:
    '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M12 8.5v7M8.5 12h7"/>',
  feed:
    '<rect x="4" y="3.5" width="16" height="12" rx="3"/><path d="M7 19h10"/><path d="M9.5 22h5" opacity=".6"/>',
  calendar:
    '<rect x="3.5" y="4.5" width="17" height="16" rx="3"/><path d="M3.5 9.5h17M8 2.8V6M16 2.8V6"/>',
  projects:
    '<rect x="3.5" y="4.5" width="4.5" height="15" rx="1.5"/><rect x="9.75" y="4.5" width="4.5" height="10.5" rx="1.5"/><rect x="16" y="4.5" width="4.5" height="13" rx="1.5"/>',
  gear:
    '<circle cx="12" cy="12" r="3.2"/><path d="M12 3.5v2.3M12 18.2v2.3M3.5 12h2.3M18.2 12h2.3M6 6l1.6 1.6M16.4 16.4L18 18M6 18l1.6-1.6M16.4 7.6L18 6"/>',
  lock:
    '<rect x="5" y="10.5" width="14" height="9.5" rx="2.5"/><path d="M8.2 10.5V8a3.8 3.8 0 0 1 7.6 0v2.5"/>',
  dots:
    '<path d="M5.5 12h.1M12 12h.1M18.5 12h.1" stroke-width="2.6"/>',
  check:
    '<path d="M5.5 12.6l4.2 4.2 8.8-9.3"/>',
  forward:
    '<path d="M9 5l7 7-7 7"/>',
  down:
    '<path d="M5.5 9.5l6.5 6.5 6.5-6.5"/>',
  close:
    '<path d="M6 6l12 12M18 6L6 18"/>',
  need:
    '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v5.2M12 16v.2"/>',
  trend:
    '<path d="M4 16.500l5-5 3.500 3.500L20 7.500"/><path d="M14.500 7.500H20V13"/>',
  sparkle:
    '<path d="M12 3.5l1.9 5.6L19.5 11l-5.6 1.9L12 18.5l-1.9-5.6L4.5 11l5.6-1.9z"/><path d="M18.5 4.5v2.5M17.25 5.75h2.5"/>',
  up:
    '<path d="M12 19V5.500M6.500 11L12 5.500 17.500 11"/>',
  few:
    '<path d="M5 9.5h14M5 14.5h9"/>',
  some:
    '<path d="M5 7.5h14M5 12h14M5 16.5h9"/>',
  many:
    '<path d="M5 6h14M5 10.5h14M5 15h14M5 19.5h14"/>',
  summary:
    '<path d="M5 6h14M5 11h14M5 16h8"/>',
  widgets:
    '<path d="M3 3h8v8H3zM14 3h7v8h-7zM3 14h8v7H3zM14 14h7v7h-7z"/>',
  panel:
    '<rect x="3.5" y="5" width="17" height="14" rx="3"/><path d="M14.5 5v14"/>',
  share: '<path d="M12 3v12.5"/><path d="m7.5 7.2 4.5-4.4 4.5 4.4"/><path d="M8 10.5H6.5A1.5 1.5 0 0 0 5 12v7a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19v-7a1.5 1.5 0 0 0-1.5-1.5H16"/>',
  link:
    '<path d="M9.8 14.2l4.4-4.4M11 6.8l1.4-1.4a4 4 0 0 1 5.8 5.8L16.8 12.6M13 17.2l-1.4 1.4a4 4 0 0 1-5.8-5.8l1.4-1.4"/>',
  resume:
    '<path d="M4.5 12a7.5 7.5 0 1 0 2.1-5.2"/><path d="M4.5 4.5v4.2h4.2"/><path d="M10.5 9.3l4.2 2.7-4.2 2.7z" fill="currentColor"/>',
  filter:
    '<path d="M4.5 6.5h15M7.5 12h9M10.5 17.5h3"/>',
  archive:
    '<rect x="3.5" y="4.5" width="17" height="4.5" rx="1.3"/><path d="M5 9v9a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 18V9M10 13h4"/>',
  eye:
    '<path d="M2.8 12S6 5.8 12 5.8 21.2 12 21.2 12 18 18.2 12 18.2 2.8 12 2.8 12z"/><circle cx="12" cy="12" r="2.8"/>',
  'format-bold': '<path d="M7 20V4h6a4 4 0 0 1 0 8H7m6 0h1a4 4 0 0 1 0 8H7"/>',
  'format-italic': '<path d="M11 4h8M5 20h8m3-16L8 20"/>',
  'format-underline': '<path d="M6 4v8a6 6 0 0 0 12 0V4M5 21h14"/>',
  'format-strike': '<path d="M5 12h14m-3-6a5 5 0 0 0-4-2c-5 0-6 5-2 7m3 3c5 2 3 6-1 6a6 6 0 0 1-5-2"/>',
  'format-bullets': '<path d="M9 6h11M9 12h11M9 18h11M4 6h.1M4 12h.1M4 18h.1"/>',
  'format-numbers': '<path d="M10 7h10M10 17h10M4 5l1-1v6m-2 5c3-2 5 0 2 3l-2 2h4"/>',
  'format-quote': '<path d="M10 7C5 8 4 12 4 16h6v-5H5m15-4c-5 1-6 5-6 9h6v-5h-5"/>',
  'format-clear': '<path d="M4 5h15M11.5 5L8 17m7-2l5 5m0-5l-5 5"/>',
  text:
    '<path d="M4 18.5L9 6l5 12.5M5.7 14.5h6.6M15.5 18.5l2.7-7 2.8 7M16.5 16h3.6"/>',
  translate:
    '<path d="M3.5 5.5h9M8 3.5v2M10.5 5.5c-.8 3.6-3.3 6.3-6.5 7.5M5.8 8.2c1.1 2 2.7 3.5 4.7 4.3M12.5 20.5l3.8-9 3.7 9M13.8 17.5h5"/>',
  smaller:
    '<path d="M6 17.5l4.2-11 4.2 11M7.4 14h5.6M17 12h4"/>',
  larger:
    '<path d="M3.5 18.5L8.7 5.5l5.2 13M5.2 14.5h7M18.5 9v6M15.5 12h6"/>',
  moon:
    '<path d="M19.5 14.2A8 8 0 0 1 9.8 4.5a8 8 0 1 0 9.7 9.7z"/>',
  marker:
    '<path d="M14.5 5.5l4 4L10 18H6v-4zM12.5 7.5l4 4M4 21h16"/>',
  focus:
    '<path d="M4 9V6a2 2 0 0 1 2-2h3M15 4h3a2 2 0 0 1 2 2v3M20 15v3a2 2 0 0 1-2 2h-3M9 20H6a2 2 0 0 1-2-2v-3"/><circle cx="12" cy="12" r="2.6"/>',
  shield:
    '<path d="M12 3.5l7 2.6v5.4c0 4.3-2.9 7.4-7 9-4.1-1.6-7-4.7-7-9V6.1z"/>',
  folder:
    '<path d="M3.5 7a2 2 0 0 1 2-2h3.8l2 2.3h7.2a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
  phone:
    '<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><line x1="11" y1="18.5" x2="13" y2="18.5"/>',
  mail:
    '<rect x="3" y="5.5" width="18" height="13" rx="2.5"/><path d="M4.5 7l7.5 5.6L19.5 7"/>',
  parcel:
    '<path d="M12 3.5l8 4.2v8.6l-8 4.2-8-4.2V7.7z"/><path d="M4 7.7l8 4.2 8-4.2M12 11.9v8.6"/><path d="M8 5.6l8 4.2"/>',
  newsletter:
    '<path d="M4 5h13v14H6a2 2 0 0 1-2-2z"/><path d="M17 9h3v8a2 2 0 0 1-2 2h-1"/><path d="M7.5 9h6M7.5 12.5h6M7.5 16h3.5"/>',
  reading:
    '<path d="M5 4.5h11a3 3 0 0 1 3 3V19l-5-2.5L9 19V7.5a3 3 0 0 0-3-3H5z"/><path d="M5 4.5a2 2 0 0 0-2 2V18a1.5 1.5 0 0 0 1.5 1.5H9"/>',
  rss:
    '<circle cx="5" cy="19" r="1.4" fill="currentColor" stroke="none"/><path d="M4 11a9 9 0 0 1 9 9M4 4a16 16 0 0 1 16 16"/>',
  podcast:
    '<path d="M4.5 13a7.5 7.5 0 0 1 15 0"/><rect x="3.5" y="12.5" width="3.5" height="6" rx="1.75"/><rect x="17" y="12.5" width="3.5" height="6" rx="1.75"/>',
  video:
    '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10.2 9.2l4.8 2.8-4.8 2.8z"/>',
  social:
    '<path d="M5.5 4.5h13a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H12l-4.5 3.8v-3.8h-2a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z"/><line x1="8" y1="9" x2="16" y2="9"/><line x1="8" y1="12.2" x2="13" y2="12.2"/>',
  trash:
    '<path d="M4.5 7h15"/><path d="M9.5 7V4.5h5V7"/><path d="M6.5 7l.8 12a1.5 1.5 0 0 0 1.5 1.4h6.4a1.5 1.5 0 0 0 1.5-1.4l.8-12"/>',
  note:
    '<path d="M6 3.5h9l4 4V19a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 19V5A1.5 1.5 0 0 1 6.5 3.5z"/><path d="M14.5 3.5V8H19"/><line x1="8.5" y1="12" x2="15.5" y2="12"/><line x1="8.5" y1="15.5" x2="13.5" y2="15.5"/>',
  saved:
    '<path d="M6.5 4.5h11a1 1 0 0 1 1 1v14.2l-6.5-4.1-6.5 4.1V5.5a1 1 0 0 1 1-1z"/>',
  savedFill:
    '<path d="M6.5 4.5h11a1 1 0 0 1 1 1v14.2l-6.5-4.1-6.5 4.1V5.5a1 1 0 0 1 1-1z" fill="currentColor"/>',
  star:
    '<path d="M12 3.8l2.5 5.1 5.6.8-4.1 4 1 5.6-5-2.6-5 2.6 1-5.6-4.1-4 5.6-.8z"/>',
  starFill:
    '<path d="M12 3.8l2.5 5.1 5.6.8-4.1 4 1 5.6-5-2.6-5 2.6 1-5.6-4.1-4 5.6-.8z" fill="currentColor"/>',
  done:
    '<circle cx="12" cy="12" r="8.5"/><path d="M8.5 12.2l2.3 2.4 4.8-5.1"/>',
  later:
    '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v4.8l3.2 2"/>',
  pin:
    '<path d="M9 4.5h6l-.8 6 3.3 3.5h-11L9.8 10.5zM12 14v6"/>',
  more:
    '<path d="M7 10.5v9H4.5a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1zM7 10.5l4-7a2.4 2.4 0 0 1 2.4 2.7L13 9.5h5.4a2 2 0 0 1 2 2.3l-1 6a2 2 0 0 1-2 1.7H7"/>',
  less:
    '<path d="M17 13.5v-9h2.5a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1zM17 13.5l-4 7a2.4 2.4 0 0 1-2.4-2.7l.4-3.3H5.6a2 2 0 0 1-2-2.3l1-6a2 2 0 0 1 2-1.7H17"/>',
  heart:
    '<path d="M12 20s-7.500-4.600-7.500-10.200A4.100 4.100 0 0 1 12 7.400a4.100 4.100 0 0 1 7.500 2.400C19.500 15.400 12 20 12 20z"/>',
  repost:
    '<path d="M7 7h9a3 3 0 0 1 3 3v3M10 4 7 7l3 3M17 17H8a3 3 0 0 1-3-3v-3M14 20l3-3-3-3"/>',
  reply:
    '<path d="M9.5 6.5L4 12l5.5 5.500"/><path d="M4.500 12H14a6 6 0 0 1 6 6v.8"/>',
  pencil:
    '<path d="M4.500 19.500l1-4.200L16.300 4.500a1.900 1.900 0 0 1 2.700 0l.5.5a1.900 1.900 0 0 1 0 2.700L8.700 18.500z"/><path d="M14.500 6.300l3.200 3.200"/>',
  undo:
    '<path d="M8 7L4 11l4 4"/><path d="M4.5 11H14a5 5 0 0 1 0 10h-2"/>',
  profile:
    '<circle cx="12" cy="8" r="3.25"/><path d="M5 20v-1a7 7 0 0 1 14 0v1"/>',
  search:
    '<circle cx="10.8" cy="10.8" r="6.5"/><line x1="15.6" y1="15.6" x2="20" y2="20"/>',
  /* Up next: three lines and a plus, as the player's queue. */
  queueAdd:
    '<path d="M4 6h11M4 11h11M4 16h7M17 14v6M14 17h6"/>',
  plus:
    '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
  back:
    '<path d="M15 5l-7 7 7 7"/>',
  play:
    '<polygon points="8,5.5 19,12 8,18.5" fill="currentColor" stroke="none"/>',
  pause:
    '<rect x="6.5" y="5.5" width="3.8" height="13" rx="1.2" fill="currentColor" stroke="none"/><rect x="13.7" y="5.5" width="3.8" height="13" rx="1.2" fill="currentColor" stroke="none"/>',
  prevChapter:
    '<path d="M6.5 6.5v11"/><polygon points="17.5,6.5 9.5,12 17.5,17.5" fill="currentColor" stroke="none"/>',
  nextChapter:
    '<path d="M17.5 6.5v11"/><polygon points="6.5,6.5 14.5,12 6.5,17.5" fill="currentColor" stroke="none"/>',
  transcript:
    '<rect x="4" y="4" width="16" height="16" rx="2.5"/><path d="M7.5 9h9M7.5 12.5h9M7.5 16h5.5"/>',
  theme:
    '<circle cx="12" cy="12" r="7.5"/><path d="M12 4.5a7.5 7.5 0 0 1 0 15z" fill="currentColor" stroke="none"/>',
  reset:
    '<path d="M4.5 12a7.5 7.5 0 1 0 2.1-5.2"/><path d="M4.5 4.5v4.2h4.2"/>',
  keyboard:
    '<rect x="3" y="6" width="18" height="12" rx="2.5"/><line x1="7" y1="10" x2="8.5" y2="10"/><line x1="11.2" y1="10" x2="12.8" y2="10"/><line x1="15.5" y1="10" x2="17" y2="10"/><line x1="8" y1="14" x2="16" y2="14"/>',
  paperclip:
    '<path d="M15.5 7.5l-6.6 6.6a2.3 2.3 0 1 0 3.2 3.2l7.1-7.1a3.8 3.8 0 0 0-5.4-5.4L6.5 12a5.3 5.3 0 0 0 7.5 7.5l6-6"/>',
  upload:
    '<path d="M12 15.5V4.5"/><path d="M7.5 9L12 4.5L16.5 9"/><path d="M4.5 15.5v3a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5v-3"/>',
  download:
    '<path d="M12 4.5v11"/><path d="M7.5 11L12 15.5L16.5 11"/><path d="M4.5 15.5v3a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5v-3"/>',
  ask:
    '<path d="M4.500 6.500a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v7.500a2 2 0 0 1-2 2H12l-4.200 3.700V16H6.500a2 2 0 0 1-2-2z"/>',
  popout: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 11h9v9h-9z"/>',
  grow:
    '<path d="M13.500 4.500h6v6M19.500 4.500l-7 7M10.500 19.500h-6v-6M4.500 19.500l7-7"/>',
  stop:
    '<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor"/>',
  external:
    '<path d="M14 5h5v5"/><path d="M19 5l-8.5 8.5"/><path d="M18 13.5v4a1.5 1.5 0 0 1-1.5 1.5h-10A1.5 1.5 0 0 1 5 17.5v-10A1.5 1.5 0 0 1 6.5 6h4"/>',
  sliders:
    '<line x1="4" y1="7" x2="20" y2="7"/><circle cx="9" cy="7" r="2" fill="var(--card)"/><line x1="4" y1="12" x2="20" y2="12"/><circle cx="15" cy="12" r="2" fill="var(--card)"/><line x1="4" y1="17" x2="20" y2="17"/><circle cx="11" cy="17" r="2" fill="var(--card)"/>',
  sun:
    '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6L7 7M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4"/>',
  moon:
    '<path d="M19.5 14.2A8 8 0 0 1 9.800 4.500a8 8 0 1 0 9.700 9.700z"/>',
  cloud:
    '<path d="M7.5 18.5h9.3a3.9 3.9 0 0 0 .5-7.8 5.6 5.6 0 0 0-10.8-.6 4.3 4.3 0 0 0 1 8.4z"/>',
  rain:
    '<path d="M7.5 15h9.3a3.6 3.6 0 0 0 .5-7.2A5.6 5.6 0 0 0 6.5 7.2a4 4 0 0 0 1 7.8zM9 18l-1 2.5M13 18l-1 2.5M17 18l-1 2.5"/>',
  snow:
    '<path d="M7.5 15h9.3a3.6 3.6 0 0 0 .5-7.2A5.6 5.6 0 0 0 6.5 7.2a4 4 0 0 0 1 7.8zM8.500 19h.1M12 20.500h.1M15.500 19h.1" />',
  storm:
    '<path d="M7.5 15h9.3a3.6 3.6 0 0 0 .5-7.2A5.6 5.6 0 0 0 6.5 7.2a4 4 0 0 0 1 7.8zM12.800 14l-2.300 3.500h3L11.200 21"/>',
  fog:
    '<path d="M6.500 11.500h11M4 15.500h13M7.500 19.500h12.500M8 7.500h8"/>',
  speaker:
    '<path d="M4 9.500v5h3.200L11.500 18V6L7.200 9.500z" fill="currentColor"/><path d="M14.800 9a4.200 4.200 0 0 1 0 6M17.300 6.500a7.800 7.800 0 0 1 0 11"/>',
  speakerLow:
    '<path d="M7 9.500v5h3.200l4.300 3.500V6l-4.300 3.500z" fill="currentColor"/>',
  speakerOff:
    '<path d="M4 9.500v5h3.200L11.500 18V6L7.200 9.500z"/><path d="M15 9.500l5 5M20 9.500l-5 5"/>',
  leaf:
    '<path d="M12 21v-8"/><path d="M12 13c-5 0-7.5-3-7.5-8 5 0 7.5 3 7.5 8z"/><path d="M12 10.5c0-4 2.5-6.5 7.5-6.5 0 4.5-2.5 6.5-7.5 6.5z"/>',
  hourglass:
    '<path d="M7 3.5h10M7 20.5h10M8 3.5c0 5 8 6 8 8.5s-8 4-8 8.5M16 3.5c0 5-8 6-8 8.5s8 4 8 8.5"/>',
  mic:
    '<rect x="9" y="3" width="6" height="11.5" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"/>',
  photo:
    '<rect x="3.5" y="5" width="17" height="14" rx="2.5"/><circle cx="8.5" cy="9.5" r="1.4"/><path d="M4.5 16.5l4.5-4.5 3.2 3.2 2.8-2.8 4.5 4.1"/>',
  clock:
    '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  key:
    '<circle cx="8" cy="15" r="3.8"/><path d="M10.8 12.2L19.5 3.5M16 7l2.5 2.5M13.3 9.7l2 2"/>',
  copy:
    '<rect x="8.5" y="8.5" width="11" height="11" rx="2.5"/><path d="M5.5 15.5H5A1.5 1.5 0 0 1 3.5 14V5A1.5 1.5 0 0 1 5 3.5h9A1.5 1.5 0 0 1 15.5 5v.5"/>',
  ticket:
    '<path d="M4 8a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-2a2 2 0 0 0 0-4z"/><path d="M14 7v10" stroke-dasharray="2 2.6"/>',
  receipt:
    '<path d="M6 3.5h12v17l-2.4-1.6-2.4 1.6-1.2-.8-1.2.8-2.4-1.6L6 20.5z"/><path d="M9.5 8.5h5M9.5 12.5h5"/>',
  power:
    '<path d="M12 3.5v8.5"/><path d="M7.2 6.8a7.5 7.5 0 1 0 9.6 0"/>',
};

/** Sections that are also a place have the drawing of that place. */
const SAME = { heartFill: 'heart', today: 'brief', event: 'calendar', settings: 'gear' };

export function iconSvg(name, size = 16) {
  const path = PATHS[SAME[name] || name] || PATHS.brief;
  return `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
}

export const preparationWave = `<svg class="start-preparing-wave" viewBox="0 0 420 72" fill="none" aria-hidden="true">
  ${[28, 21, 14, 7, -5, -9, -13, -17].map((amplitude, index) => {
    const points = Array.from({ length: 85 }, (_, n) => {
      const phase = Math.PI * n / 84;
      return `${n * 5},${(36 - amplitude * Math.sin(phase) ** 2 * Math.sin(5 * phase)).toFixed(1)}`;
    });
    return `<polyline points="${points.join(' ')}" stroke="${amplitude > 0 ? '#8957ff' : 'currentColor'}" stroke-width="${amplitude > 0 ? 1.6 : 1}" opacity="${index < 4 ? 1 - index * .2 : .5}"/>`;
  }).join('')}
</svg>`;
