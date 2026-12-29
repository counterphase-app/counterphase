/**
 * Add and remove sources in `counterphase serve`.
 *
 * A native dialog outside the app root, so that updates of the feed do not redraw what is being typed.
 */
import { askRemoval } from './removeDialog.js';
import { megabytes } from '../../shared/dictation/views.js';
import { mountTopicDiscovery } from './topicDiscovery.js';
import { iconSvg } from '../../shared/icons.js';
import { withMic } from '../../shared/dictation/mic.js';
import { OPML_TYPES } from '../../shared/pickFile.js';
import { displayUrlHost, escapeHtml } from '../../shared/html.js';

const TYPES = {
  feed: { label: 'Website', icon: 'reading' },
  podcast: { label: 'Podcast', icon: 'podcast' },
  youtube: { label: 'YouTube', icon: 'video' },
  mastodon: { label: 'Mastodon', icon: 'social' },
  bluesky: { label: 'Bluesky', icon: 'social' },
};

/** @param {{ id: string, type: string, title: string, address: string, problem?: string, off?: boolean, prepareTranscripts?: boolean }[]} sources */
export function renderSourceList(sources, speech) {
  if (!sources.length) return '<p class="src-dim">You do not follow anything yet.</p>';
  const auto = speech && speech.state !== 'unsupported' ? speech.auto : null;
  const isOn = (id) => auto?.shows.some((show) => show.id === id);
  const needsModel = auto?.shows.length && speech.state !== 'ready';
  return `${auto?.note ? `<p class="src-dim">${escapeHtml(auto.note)}</p>` : ''}${needsModel ? `<p class="src-dim">New episodes wait for the speech model. ${speech.state === 'fetching' ? 'It is downloading.'
    : `One download, ${megabytes(speech.bytes)}. <button type="button" class="text-btn" data-speech-model>Download model</button>`}</p>` : ''}<ul class="src-list">${sources
    .map((source, index) => {
      // A channel that came in with a file of feeds is kept as a feed; it is still YouTube to the person.
      const isChannel = source.type === 'feed' && /^https?:\/\/(?:www\.)?youtube\.com\//.test(source.address);
      const type = TYPES[isChannel ? 'youtube' : source.type] || TYPES.feed;
      return `
        <li>
          <span class="src-icon">${iconSvg(type.icon, 16)}</span>
          <div class="src-text">
            <strong>${escapeHtml(source.title)}</strong>
            <span class="src-dim">${type.label} · ${escapeHtml(/^https?:/.test(source.address) ? displayUrlHost(source.address) : source.address)}</span>
            ${source.off ? '<span class="src-dim">Switched off in Settings, so nothing is fetched.</span>' : ''}
            ${source.problem && !source.off ? `<span class="src-problem">Could not be refreshed. ${escapeHtml(source.problem)}</span>` : ''}
            ${source.prepareTranscripts === undefined ? '' : `
              <label class="src-transcript-choice">
                <input type="checkbox" class="switch" role="switch" data-prepare-transcripts="${escapeHtml(source.id)}"
                  aria-label="Prepare transcripts for new episodes of ${escapeHtml(source.title)}"
                  aria-describedby="src-transcript-hint-${index}"${source.prepareTranscripts ? ' checked' : ''}${source.off && !source.prepareTranscripts ? ' disabled' : ''} />
                Prepare transcripts for new episodes
              </label>
              <span class="src-dim" id="src-transcript-hint-${index}">Counterphase contacts the publisher’s transcript host for timed transcripts and selects excerpts locally on your Counterphase server.</span>
            `}
            ${!auto || source.type !== 'podcast' || source.prepareTranscripts === undefined ? '' : `
              <label class="src-transcript-choice">
                <input type="checkbox" class="switch" role="switch" data-transcribe-new="${escapeHtml(source.id)}"
                  aria-label="Transcribe new episodes of ${escapeHtml(source.title)}"${isOn(source.id) ? ' checked' : ''}${source.off && !isOn(source.id) ? ' disabled' : ''} />
                Transcribe new episodes
              </label>
              <span class="src-dim">On this computer, for episodes that the publisher gives no transcript of.</span>
            `}
          </div>
          <button type="button" class="pill-btn compact" data-remove="${escapeHtml(source.id)}" aria-label="Remove ${escapeHtml(source.title)}">Remove</button>
        </li>`;
    })
    .join('')}</ul>`;
}

/**
 * @param {{ call: (path: string, payload?: unknown) => Promise<any>, onChange: () => void, onPeople?: (network: string) => void }} options   `onPeople` opens the window to bring in whom they follow there
 */
export async function openSourcesDialog({ call, onChange, onPeople }) {
  if (document.querySelector('.src-dialog')) return;
  const anchor = document.activeElement;
  const dialog = document.createElement('dialog');
  dialog.className = 'src-dialog';
  dialog.setAttribute('aria-labelledby', 'src-title');
  dialog.innerHTML = `
    <div class="src-inner">
      <div class="src-head"><h2 id="src-title">Sources</h2><button type="button" class="text-btn" id="src-close">Done</button></div>
      <form id="src-form">
        <label for="src-address">Add a source</label>
        <div class="src-add">
          ${withMic(`<input id="src-address" data-dictation-mode="raw" type="text" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="2000" placeholder="example.com" aria-describedby="src-hint" required />`, { ai: false })}
          <button type="submit" class="primary-pill" id="src-submit">Add</button>
        </div>
        <p class="src-dim" id="src-hint">The address of a website, podcast or YouTube channel, or a Mastodon or Bluesky name such as @name@example.social. Only public sources.</p>
        <div class="src-transfer">
          <button type="button" class="pill-btn" id="src-import">Import OPML file</button>
          <button type="button" class="pill-btn" id="src-export">Export OPML file</button>
        </div>
        <div class="src-transfer">
          <button type="button" class="pill-btn" data-network="bluesky">Bring in from Bluesky</button>
          <button type="button" class="pill-btn" data-network="mastodon">Bring in from Mastodon</button>
        </div>
      </form>
      <section id="src-topic-discovery" aria-label="Bluesky topic search"></section>
      <input type="file" id="src-file" accept="${OPML_TYPES}" hidden />
      <p class="src-status" id="src-status" role="status"></p>
      <section aria-label="Sources you follow" id="src-sources"><p class="src-dim">Loading…</p></section>
    </div>`;
  const byId = (id) => dialog.querySelector(`#${id}`);
  const input = byId('src-address');
  let listed = [];
  let exporting = false;

  function say(message, { isProblem = false } = {}) {
    const status = byId('src-status');
    status.classList.toggle('src-problem', isProblem);
    status.textContent = message;
  }

  let speech = null;
  const draw = ({ sources = listed } = {}) => {
    listed = sources;
    byId('src-sources').innerHTML = renderSourceList(sources, speech);
  };

  async function add(address) {
    const submit = byId('src-submit');
    if (submit.disabled) return;
    submit.disabled = true;
    say('Checking that address…');
    try {
      const answer = await call('/api/sources/add', { address });
      draw(answer);
      say(`${answer.added} was added. New items appear in a moment.`);
      input.value = '';
      onChange();
    } catch (err) {
      say(err.message, { isProblem: true });
    } finally {
      submit.disabled = false;
      input.focus();
    }
  }

  async function importFile(file) {
    say('Reading that file…');
    try {
      const answer = await call('/api/sources/import', { text: await file.text() });
      const { added, known, left } = answer;
      draw(answer);
      say([`Added ${added} source${added === 1 ? '' : 's'} from your file.`, known ? `You already follow ${known} of them.` : '', left ? `${left} did not fit, because Counterphase has a limit.` : ''].filter(Boolean).join(' '));
      if (added) onChange();
    } catch (err) {
      say(err.message, { isProblem: true });
    }
  }

  async function exportFile() {
    if (exporting) return;
    exporting = true;
    try {
      const { text } = await call('/api/sources/export');
      if (!dialog.open) return;
      if (!text) return say('No feeds available to export.');
      const href = URL.createObjectURL(new Blob([text], { type: 'text/x-opml;charset=utf-8' }));
      Object.assign(document.createElement('a'), { href, download: 'counterphase-feeds.opml' }).click();
      setTimeout(() => URL.revokeObjectURL(href), 60_000);
      say('');
    } catch {
      say('Couldn’t export feeds. Try again.', { isProblem: true });
    } finally {
      exporting = false;
    }
  }

  async function remove(id) {
    try {
      const source = listed.find((one) => one.id === id);
      const count = await call(`/api/sources/removal?id=${encodeURIComponent(id)}`);
      let answer;
      const type = ['mastodon', 'bluesky'].includes(source?.type) ? 'social' : source?.type || 'feed';
      const isRemoved = await askRemoval({ label: source?.title || 'this source', type, count }, async (choice) => {
        answer = await call('/api/sources/remove', { id, ...choice });
      });
      if (!isRemoved) return;
      draw(answer);
      say(`${answer.removed.title} and its items were removed.`);
      input.focus();
      onChange();
    } catch (err) {
      say(err.message, { isProblem: true });
    }
  }

  // The page's single-key shortcuts must not act on the feed behind the dialog.
  dialog.addEventListener('keydown', (event) => event.stopPropagation());
  dialog.addEventListener('close', () => {
    dialog.remove();
    if (anchor?.isConnected && !document.querySelector('dialog[open]')) anchor.focus({ preventScroll: true });
  });
  byId('src-form').addEventListener('submit', (event) => {
    event.preventDefault();
    void add(input.value);
  });
  byId('src-file').addEventListener('change', ({ target }) => {
    const [file] = target.files;
    target.value = '';
    if (file) void importFile(file);
  });
  async function speechCall(path, payload) {
    speech = await call(path, payload);
    draw();
    onChange();
  }
  dialog.addEventListener('change', async ({ target }) => {
    const show = target.dataset.transcribeNew;
    if (show) {
      const on = target.checked;
      target.disabled = true;
      try {
        await speechCall('/api/speech/shows', { id: show, on });
        say(on ? 'New episodes of this show are transcribed.' : 'New episodes are not transcribed by themselves.');
      } catch (err) {
        target.checked = !on;
        target.disabled = false;
        say(err.message, { isProblem: true });
      }
      return;
    }
    const id = target.dataset.prepareTranscripts;
    if (!id) return;
    const on = target.checked;
    target.disabled = true;
    try {
      await call('/api/sources/prepare-transcripts', { id, on });
      say(on ? 'Transcript preparation is on for new episodes.' : 'Transcript preparation is off.');
      onChange();
    } catch (err) {
      target.checked = !on;
      say(err.message, { isProblem: true });
    } finally {
      target.disabled = false;
    }
  });
  dialog.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (event.target === dialog || button?.id === 'src-close') dialog.close();
    else if (button?.dataset.speechModel !== undefined) void speechCall('/api/speech/fetch', {}).catch((err) => say(err.message, { isProblem: true }));
    else if (button?.dataset.network) {
      dialog.close();
      onPeople?.(button.dataset.network);
    } else if (button?.id === 'src-import') byId('src-file').click();
    else if (button?.id === 'src-export') void exportFile();
    else if (button?.dataset.remove) void remove(button.dataset.remove);
  });
  document.body.append(dialog);
  dialog.showModal();
  input.focus();
  void mountTopicDiscovery(byId('src-topic-discovery'), { call, onChange });
  try {
    const [list, found] = await Promise.all([call('/api/sources/list'), call('/api/speech/status').catch(() => null)]);
    speech = found;
    draw(list);
  } catch (err) {
    byId('src-sources').textContent = '';
    say(err.message, { isProblem: true });
  }
}
