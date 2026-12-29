/**
 * Colour for the weather: which condition an icon shows, its parts, and the hue of a temperature. Colours themselves are
 * tokens per theme (design/reference.css), and the skies behind the card are in weather-colour.css; this only names them.
 */

const CLOUD = 'M7.5 18.5h9.3a3.9 3.9 0 0 0 .5-7.8 5.6 5.6 0 0 0-10.8-.6 4.3 4.3 0 0 0 1 8.4z';
const HIGH_CLOUD = 'M7.5 15h9.3a3.6 3.6 0 0 0 .5-7.2A5.6 5.6 0 0 0 6.5 7.2a4 4 0 0 0 1 7.8z';
const LOW_CLOUD = 'M6.5 19.5h8.3a3.4 3.4 0 0 0 .4-6.8 4.9 4.9 0 0 0-9.4-.5 3.7 3.7 0 0 0 .7 7.3z';
const MOON = 'M19.5 14.2A8 8 0 0 1 9.8 4.5a8 8 0 1 0 9.7 9.7z';

/** Each condition's parts, back to front: the token that colours it, and its shape. */
const PARTS = {
  sun: [['sun', '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6L7 7M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4"/>']],
  moon: [['moon', `<path d="${MOON}"/>`]],
  partly: [['sun', '<path d="M12.9 7.3a3.2 3.2 0 1 1 5.3 3.2M16 2.2v.6M20.2 4l.4-.4M21.4 8.2h.6M11.8 4l-.4-.4"/>'], ['cloud', `<path d="${LOW_CLOUD}"/>`]],
  'partly-night': [['moon', `<path transform="translate(12.6 .6) scale(.45)" stroke-width="3.6" d="${MOON}"/>`], ['cloud', `<path d="${LOW_CLOUD}"/>`]],
  cloudy: [['cloud', `<path d="${CLOUD}"/>`]],
  rain: [['cloud', `<path d="${HIGH_CLOUD}"/>`], ['rain', '<path d="M9 18l-1 2.5M13 18l-1 2.5M17 18l-1 2.5"/>']],
  snow: [['cloud', `<path d="${HIGH_CLOUD}"/>`], ['snow', '<path stroke-width="2.4" d="M8.5 19h.1M12 20.5h.1M15.5 19h.1"/>']],
  storm: [['thunder', `<path d="${HIGH_CLOUD}"/>`], ['sun', '<path d="M12.8 14l-2.3 3.5h3L11.2 21"/>']],
  fog: [['fog', '<path d="M6.5 11.5h11M4 15.5h13M7.5 19.5h12.5M8 7.5h8"/>']],
};

/** The condition an hour's icon shows. Night has its own for a clear and a partly cloudy sky; an overcast one looks the same. */
export function weatherKind(entry) {
  const night = entry?.isDay === false;
  switch (entry?.sky) {
    case 'clear': return night ? 'moon' : 'sun';
    case 'partly': return night ? 'partly-night' : 'partly';
    case 'drizzle': return 'rain';
    case 'rain': case 'snow': case 'storm': case 'fog': return entry.sky;
    default: return 'cloudy';
  }
}

/** The icon for a forecast entry, the same box and line as every other icon. */
export function weatherIcon(entry, size) {
  const kind = weatherKind(entry);
  return `<svg class="ic wi" data-sky="${kind}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PARTS[kind].map(([tone, shape]) => `<g class="wi-${tone}">${shape}</g>`).join('')}</svg>`;
}

const TWILIGHT_MS = 45 * 60_000;

/** The forecast's own day or night. One that does not say counts 7 to 19 o'clock here as day. */
const isDayAt = (now, at) => (typeof now.isDay === 'boolean' ? now.isDay : new Date(at).getHours() >= 7 && new Date(at).getHours() < 19);

/**
 * The sky behind the weather card (weather-colour.css has one gradient for each). Empty for the neutral card.
 * @param {{ now?: any, hours?: any[], sun?: number[] } | null | undefined} weather   `sun`: when it rises and sets, if the forecast says
 */
export function weatherSky(weather, { isOn = true, at = Date.now() } = {}) {
  const now = weather?.now || weather?.hours?.[0];
  if (!isOn || !now) return '';
  if (now.sky === 'storm') return 'storm';
  const isOpen = now.sky === 'clear' || now.sky === 'partly';
  if (isOpen && weather.sun?.some((turn) => Math.abs(turn - at) <= TWILIGHT_MS)) return 'twilight';
  if (!isDayAt(now, at)) return now.sky === 'clear' ? 'clear-night' : 'cloudy-night';
  return { clear: 'clear', partly: 'partly', drizzle: 'rain', rain: 'rain', snow: 'snow', fog: 'fog' }[now.sky] || 'cloudy';
}

/** Below 12 °C towards cold (all of it at 0), above 18 towards warm (all of it at 26); between them, plain ink. */
export function temperatureHue(celsius) {
  if (!Number.isFinite(celsius)) return { side: 'none', strength: 0 };
  if (celsius < 12) return { side: 'cold', strength: Math.min(1, (12 - celsius) / 12) };
  if (celsius > 18) return { side: 'warm', strength: Math.min(1, (celsius - 18) / 8) };
  return { side: 'none', strength: 0 };
}

/** The same as a style attribute, always from Celsius, so the chosen unit cannot change it. Empty for plain ink. */
export function temperatureStyle(celsius) {
  const { side, strength } = temperatureHue(celsius);
  const share = Math.round(strength * 100);
  return share ? ` style="--temp:var(--temp-${side});--temp-share:${share}%"` : '';
}
