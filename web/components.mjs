// Offline discovery and composition for installed plugins. No account or browser access.
import { parseArgs } from 'node:util';
import {
  DEFAULT_SECTION_IDS, LIVE_DEFAULT_SECTION_IDS, SECTION_LABELS, SERVER_DEFAULT_SECTION_IDS, THEME_LABELS,
  parseCustomizationConfig, serializeCustomizationConfig,
} from './src/state/customization.js';
import { MAX_INTERESTS, MAX_INTEREST_LENGTH } from './src/state/interests.js';

// `availability` tells agents what a user can have today. Change it only when a release ships the feature.
const targets = {
  server: {
    availability: 'available',
    summary: 'Real public feeds in the browser, served from this computer. No Mac app needed. Tested on macOS only.',
    sections: SERVER_DEFAULT_SECTION_IDS, data: 'public feeds', persistence: 'this computer',
    requires: ['Node.js 24.24+', 'browser'], setup: 'counterphase.mjs suggest', start: 'counterphase.mjs open',
    review: 'the change_page tool; the page announces each change, with Undo',
  },
  demo: {
    availability: 'available',
    summary: 'Local browser demo with sample content. No Mac app needed.',
    sections: DEFAULT_SECTION_IDS, data: 'sample', persistence: 'browser',
    requires: ['Node.js', 'browser'], review: 'propose-layout.mjs',
  },
  live: {
    availability: 'unreleased',
    summary: 'Reads your own content from Counterphase on the same Mac. Not in a released Mac app yet. Separate from the demo.',
    sections: LIVE_DEFAULT_SECTION_IDS, data: 'read-only summaries', persistence: 'session',
    requires: ['development build of Counterphase for Mac with Local live web reader', 'Mac local reader session on this computer', 'Node.js', 'browser'],
    review: 'Settings, Layout from your agent, in the connected reader',
  },
  iphone: {
    availability: 'unreleased',
    summary: 'Pairs the iPhone app with a Mac. Not released yet. Needs neither the demo nor the live reader.',
    sections: null, data: 'paired companion', requires: ['iOS 26+', 'development builds of Counterphase for iPhone and for Mac with iPhone & Devices', 'macOS 15+', 'shared Wi-Fi or Tailscale'],
    pairing: 'On Mac open Settings → iPhone & Devices → Add iPhone. On iPhone choose Connect my Mac and scan the code.',
    optionalAI: ['local model', 'cloud provider', 'CLI agent on Mac'],
    review: null,
  },
};

function run() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      theme: { type: 'string' },
      interest: { type: 'string', multiple: true },
    },
  });
  if (values.help) {
    return [
      'Usage:',
      '  node components.mjs',
      '  node components.mjs <server|demo|live> <section...> [--theme <theme>] [--interest <topic>...]',
      '',
      ...Object.entries(targets).map(([id, target]) => `  ${id.padEnd(8)}${target.summary}`),
    ].join('\n');
  }
  if (!positionals.length && !Object.keys(values).length) {
    return { format: 'counterphase-components-1', targets, labels: SECTION_LABELS,
      themes: Object.keys(THEME_LABELS), maxInterests: MAX_INTERESTS, maxInterestLength: MAX_INTEREST_LENGTH };
  }
  const [target, ...sections] = positionals;
  if (!Object.hasOwn(targets, target) || !targets[target].sections || !sections.length) {
    throw new Error('Unsupported target or missing sections');
  }
  const raw = serializeCustomizationConfig({ sections, theme: values.theme, interests: values.interest });
  return serializeCustomizationConfig(parseCustomizationConfig(raw, { allowedSectionIds: targets[target].sections }));
}

try {
  const result = run();
  process.stdout.write((typeof result === 'string' ? result : JSON.stringify(result)) + '\n');
} catch {
  process.stderr.write('Unsupported Counterphase layout. Run node components.mjs for allowed targets, sections and themes.\n');
  process.exitCode = 1;
}
