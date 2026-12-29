/** Client state for the private daily Journal (Brief field + Saved → Journal view + media/links). */
import { bytesToBase64, dataUrlToBlob, MAX_RECORD_SECONDS, probeAudioDuration, startAudioRecorder, transcribeAudioLocal } from './media.js';

const MAX_PICTURE_BYTES = 10 * 1024 * 1024;
const MAX_PICTURES = 10;
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const MAX_AUDIO = 5;

function localDay(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function localTime(now = new Date()) {
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
}

export function journalSlice(core) {
  const { state, own } = core;
  Object.assign(state, {
    showsJournal: false,
    journal: {
      isFolded: false,
      editingId: '',
      error: '',
      filesError: '',
      isBusy: false,
      isUploading: false,
      showLinkInput: false,
      isLookingLink: false,
      isRecording: false,
      recordSec: 0,
      transcribingId: '',
      draftPictures: [],
      draftAudio: [],
      draftLinks: [],
      lightbox: null,
      mediaCache: {},
    },
  });

  /** Active MediaRecorder handle, kept out of serialized state. */
  let recorder = null;
  /** Audio Blobs by id for local transcription without re-downloading. */
  const audioBlobs = new Map();
  /** In-flight media fetches to avoid duplicate requests. */
  const loadingMedia = new Set();

  const set = (patch) => {
    state.journal = { ...state.journal, ...patch };
    core.notify();
  };

  async function callJournal(path, body) {
    if (core.guardReadOnly?.()) return null;
    try {
      const answer = await own.activeAdapter.callFeature(`/api/journal/${path}`, body);
      const snapshot = await own.activeAdapter.sync({ force: true });
      if (snapshot) core.applyServerSnapshot(snapshot);
      core.notify();
      return answer;
    } catch (err) {
      set({ error: err?.message || 'Could not save journal entry.' });
      return null;
    }
  }

  function revokeDraftAudioUrls() {
    for (const clip of state.journal.draftAudio || []) {
      if (clip.blobUrl && typeof URL?.revokeObjectURL === 'function') URL.revokeObjectURL(clip.blobUrl);
    }
  }

  /** Undo in the notice, as everywhere else. The server keeps what was taken out. */
  function offerUndo(label, id) {
    if (id) {
      core.pushUndo(label);
      Object.assign(state.undoStack.at(-1), { step: { undo: async () => {
        if ((await callJournal('undo', { id }))?.ok) core.setToast('Undone', false);
        core.notify();
      } } });
    }
    core.setToast(label, Boolean(id));
    core.notify();
  }

  async function uploadPictureFile(file, entryId = '') {
    if (!entryId && state.journal.draftPictures.length >= MAX_PICTURES) {
      set({ error: `You can add up to ${MAX_PICTURES} pictures per entry.` });
      return false;
    }
    if (file.size > MAX_PICTURE_BYTES) {
      set({ error: 'Pictures can be up to 10 MB each.' });
      return false;
    }
    set({ isUploading: true, error: '' });
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const payload = {
        kind: 'picture',
        name: file.name || 'photo.jpg',
        type: file.type || '',
        day: localDay(),
        data: bytesToBase64(bytes),
        ...(entryId ? { entryId } : {}),
      };
      const res = await own.activeAdapter.callFeature('/api/journal/upload', payload);
      if (entryId) {
        const snapshot = await own.activeAdapter.sync({ force: true });
        if (snapshot) core.applyServerSnapshot(snapshot);
        set({
          isUploading: false,
          mediaCache: { ...state.journal.mediaCache, [res.attachment.id]: { ...(state.journal.mediaCache[res.attachment.id] || {}), thumbUrl: res.thumbDataUrl } },
        });
      } else {
        set({
          isUploading: false,
          draftPictures: [...state.journal.draftPictures, { ...res.attachment, thumbDataUrl: res.thumbDataUrl }],
          mediaCache: { ...state.journal.mediaCache, [res.attachment.id]: { ...(state.journal.mediaCache[res.attachment.id] || {}), thumbUrl: res.thumbDataUrl } },
        });
      }
      return true;
    } catch (err) {
      set({ isUploading: false, error: err?.message || 'Could not add that picture.' });
      return false;
    }
  }

  async function uploadAudioBlob(blob, { name = 'voice-note.webm', durationSec = 0, entryId = '' } = {}) {
    if (!entryId && state.journal.draftAudio.length >= MAX_AUDIO) {
      set({ error: `You can add up to ${MAX_AUDIO} voice notes per entry.` });
      return false;
    }
    if (blob.size > MAX_AUDIO_BYTES) {
      set({ error: 'Audio files can be up to 25 MB.' });
      return false;
    }
    const sec = durationSec || (await probeAudioDuration(blob));
    if (sec > MAX_RECORD_SECONDS) {
      set({ error: 'Audio clips can be up to 10 minutes long.' });
      return false;
    }
    set({ isUploading: true, error: '' });
    try {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const res = await own.activeAdapter.callFeature('/api/journal/upload', {
        kind: 'audio',
        name,
        type: blob.type || '',
        day: localDay(),
        durationSec: sec,
        data: bytesToBase64(bytes),
        ...(entryId ? { entryId } : {}),
      });
      const blobUrl = typeof URL?.createObjectURL === 'function' ? URL.createObjectURL(blob) : '';
      audioBlobs.set(res.attachment.id, blob);
      if (entryId) {
        const snapshot = await own.activeAdapter.sync({ force: true });
        if (snapshot) core.applyServerSnapshot(snapshot);
        set({
          isUploading: false,
          mediaCache: { ...state.journal.mediaCache, [res.attachment.id]: { ...(state.journal.mediaCache[res.attachment.id] || {}), audioUrl: blobUrl } },
        });
      } else {
        set({
          isUploading: false,
          draftAudio: [...state.journal.draftAudio, { ...res.attachment, blobUrl }],
          mediaCache: { ...state.journal.mediaCache, [res.attachment.id]: { ...(state.journal.mediaCache[res.attachment.id] || {}), audioUrl: blobUrl } },
        });
      }
      return true;
    } catch (err) {
      set({ isUploading: false, error: err?.message || 'Could not add that audio clip.' });
      return false;
    }
  }

  async function ensureMedia(id, kind, size = 'thumb') {
    if (!id || !own.activeAdapter?.callFeature) return null;
    const cached = state.journal.mediaCache[id];
    if (kind === 'picture' && size === 'thumb' && cached?.thumbUrl) return cached.thumbUrl;
    if (kind === 'picture' && size === 'full' && cached?.fullUrl) return cached.fullUrl;
    if (kind === 'audio' && cached?.audioUrl) return cached.audioUrl;

    const key = `${id}:${kind}:${size}`;
    if (loadingMedia.has(key)) return null;
    loadingMedia.add(key);
    try {
      const res = await own.activeAdapter.callFeature(`/api/journal/media?id=${encodeURIComponent(id)}&size=${encodeURIComponent(size)}`);
      if (!res?.dataUrl) return null;
      const prev = state.journal.mediaCache[id] || {};
      if (kind === 'audio') {
        const blob = dataUrlToBlob(res.dataUrl);
        if (blob) audioBlobs.set(id, blob);
        const audioUrl = blob && typeof URL?.createObjectURL === 'function' ? URL.createObjectURL(blob) : res.dataUrl;
        set({ mediaCache: { ...state.journal.mediaCache, [id]: { ...prev, audioUrl } } });
        return audioUrl;
      }
      const field = size === 'full' ? 'fullUrl' : 'thumbUrl';
      set({ mediaCache: { ...state.journal.mediaCache, [id]: { ...prev, [field]: res.dataUrl } } });
      return res.dataUrl;
    } catch {
      return null;
    } finally {
      loadingMedia.delete(key);
    }
  }

  return {
    showJournal(isOn) {
      state.showsJournal = Boolean(isOn);
      if (isOn) {
        state.showsHighlights = false;
        state.showsInProgress = false;
      }
      core.notify();
    },

    openJournal() {
      if (core.isServer) return core.actions.openLibrary('journal');
      state.section = 'saved';
      state.showsHighlights = false;
      state.showsInProgress = false;
      state.showsJournal = true;
      core.notify();
    },

    toggleJournalFold(force) {
      set({ isFolded: typeof force === 'boolean' ? force : !state.journal.isFolded, error: '' });
    },

    startEditJournal(id) {
      set({ editingId: id || '', error: '' });
    },

    toggleJournalLinkInput(force) {
      set({ showLinkInput: typeof force === 'boolean' ? force : !state.journal.showLinkInput, error: '' });
    },

    async setJournalSettings(patch, { forFiles = false } = {}) {
      if (forFiles) set({ filesError: '' });
      if (core.guardReadOnly?.()) return null;
      try {
        const answer = await own.activeAdapter.callFeature('/api/journal/settings', patch);
        const snapshot = await own.activeAdapter.sync({ force: true });
        if (snapshot) core.applyServerSnapshot(snapshot);
        set({ ...(forFiles ? { filesError: '' } : { error: '' }) });
        return answer;
      } catch (err) {
        set(forFiles ? { filesError: err?.message || 'Could not update journal folder.' } : { error: err?.message || 'Could not save journal settings.' });
        return null;
      }
    },

    async openJournalFolder() {
      if (core.guardReadOnly?.()) return false;
      set({ filesError: '' });
      try {
        await own.activeAdapter.callFeature('/api/journal/open-folder', {});
        return true;
      } catch (err) {
        set({ filesError: err?.message || 'Could not open that folder.' });
        return false;
      }
    },

    async uploadJournalFiles(fileList, { kindHint = '' } = {}) {
      if (core.guardReadOnly?.()) return;
      const files = [...(fileList || [])].filter((file) => file && typeof file.arrayBuffer === 'function');
      for (const file of files) {
        const isAudio = kindHint === 'audio' || /^audio\//i.test(file.type || '') || /\.(?:webm|ogg|mp3|m4a|wav|flac|aac|mp4)$/i.test(file.name || '');
        if (isAudio) {
          await uploadAudioBlob(file, { name: file.name || 'voice-note.webm' });
        } else {
          await uploadPictureFile(file);
        }
      }
    },

    async removeDraftJournalPicture(id) {
      const next = state.journal.draftPictures.filter((p) => p.id !== id);
      set({ draftPictures: next, error: '' });
      await own.activeAdapter.callFeature('/api/journal/stage/remove', { id }).catch(() => {});
    },

    async removeDraftJournalAudio(id) {
      const found = state.journal.draftAudio.find((a) => a.id === id);
      if (found?.blobUrl && typeof URL?.revokeObjectURL === 'function') URL.revokeObjectURL(found.blobUrl);
      audioBlobs.delete(id);
      set({ draftAudio: state.journal.draftAudio.filter((a) => a.id !== id), error: '' });
      await own.activeAdapter.callFeature('/api/journal/stage/remove', { id }).catch(() => {});
    },

    removeDraftJournalLink(url) {
      set({ draftLinks: state.journal.draftLinks.filter((l) => l.url !== url), error: '' });
    },

    async addDraftJournalLink(rawUrl) {
      if (core.guardReadOnly?.()) return false;
      const trimmed = String(rawUrl || '').trim();
      if (!trimmed || state.journal.isLookingLink) return false;
      set({ isLookingLink: true, error: '' });
      try {
        const { link } = await own.activeAdapter.callFeature('/api/journal/link-preview', { url: trimmed });
        const exists = state.journal.draftLinks.some((l) => l.url === link.url);
        set({
          isLookingLink: false,
          showLinkInput: false,
          draftLinks: exists ? state.journal.draftLinks : [...state.journal.draftLinks, link],
        });
        return true;
      } catch (err) {
        set({ isLookingLink: false, error: err?.message || 'Could not add that link.' });
        return false;
      }
    },

    async startJournalRecording() {
      if (core.guardReadOnly?.() || state.journal.isRecording) return;
      set({ error: '' });
      const handle = await startAudioRecorder({
        onTick: (sec) => set({ isRecording: true, recordSec: sec }),
        onDone: async ({ blob, durationSec, mimeType }) => {
          recorder = null;
          set({ isRecording: false, recordSec: 0 });
          const ext = mimeType.includes('mp4') ? 'm4a' : mimeType.includes('ogg') ? 'ogg' : 'webm';
          await uploadAudioBlob(blob, { name: `voice-note-${localTime().replace(':', '')}.${ext}`, durationSec });
        },
        onCancel: () => {
          recorder = null;
          set({ isRecording: false, recordSec: 0 });
        },
        onError: (message) => {
          recorder = null;
          set({ isRecording: false, recordSec: 0, error: message });
        },
      });
      if (handle) {
        recorder = handle;
        set({ isRecording: true, recordSec: 0 });
      }
    },

    stopJournalRecording() {
      recorder?.stop();
    },

    cancelJournalRecording() {
      recorder?.cancel();
    },

    async transcribeJournalAudio(attachmentId, entryId = '') {
      if (core.guardReadOnly?.() || state.journal.transcribingId) return false;
      if (state.server?.speech?.state !== 'ready') return false;
      set({ transcribingId: attachmentId, error: '' });
      try {
        let blob = audioBlobs.get(attachmentId);
        if (!blob) {
          const res = await own.activeAdapter.callFeature(`/api/journal/media?id=${encodeURIComponent(attachmentId)}&size=full`);
          blob = dataUrlToBlob(res?.dataUrl);
          if (blob) audioBlobs.set(attachmentId, blob);
        }
        if (!blob) throw new Error('Could not load that voice note.');
        const transcript = await transcribeAudioLocal(blob, (path, payload) => own.activeAdapter.callFeature(path, payload));
        if (!transcript) {
          set({ transcribingId: '', error: 'No speech was found in that voice note.' });
          return false;
        }
        if (entryId) {
          await callJournal('transcript', { entryId, attachmentId, transcript });
        } else {
          await own.activeAdapter.callFeature('/api/journal/transcript', { attachmentId, transcript }).catch(() => {});
          set({
            draftAudio: state.journal.draftAudio.map((clip) => (clip.id === attachmentId ? { ...clip, transcript } : clip)),
          });
        }
        set({ transcribingId: '' });
        core.setToast?.('Voice note transcribed on this computer.', false);
        return true;
      } catch (err) {
        set({ transcribingId: '', error: err?.message || 'Couldn’t transcribe that voice note.' });
        return false;
      }
    },

    prefetchJournalMedia() {
      const journal = state.server?.journal;
      if (!journal || !own.activeAdapter?.callFeature) return;
      // Entries stay readable after the journal is switched off.
      if (!journal.enabled && !(state.section === 'saved' && state.libraryTab === 'journal')) return;
      const entries = journal.entries || [];
      const today = localDay();
      const onPage = state.showsJournal || (state.section === 'saved' && state.libraryTab === 'journal');
      const wanted = onPage ? entries : entries.filter((e) => e.day === today);
      for (const entry of wanted) {
        for (const pic of entry.pictures || []) {
          if (!state.journal.mediaCache[pic.id]?.thumbUrl) void ensureMedia(pic.id, 'picture', 'thumb');
        }
        for (const clip of entry.audio || []) {
          if (!state.journal.mediaCache[clip.id]?.audioUrl) void ensureMedia(clip.id, 'audio', 'full');
        }
      }
    },

    async openJournalLightbox(id, name = '') {
      const cached = state.journal.mediaCache[id];
      set({ lightbox: { id, name, dataUrl: cached?.fullUrl || cached?.thumbUrl || '', loading: !cached?.fullUrl } });
      if (!cached?.fullUrl) {
        const fullUrl = await ensureMedia(id, 'picture', 'full');
        if (state.journal.lightbox?.id === id) {
          set({ lightbox: { id, name, dataUrl: fullUrl || state.journal.lightbox.dataUrl, loading: false } });
        }
      }
    },

    closeJournalLightbox() {
      if (state.journal.lightbox) set({ lightbox: null });
    },

    async addJournalEntry(text) {
      const trimmed = String(text || '').trim();
      const { draftPictures, draftAudio, draftLinks } = state.journal;
      const hasMedia = draftPictures.length > 0 || draftAudio.length > 0 || draftLinks.length > 0;
      if ((!trimmed && !hasMedia) || state.journal.isBusy) return false;
      set({ isBusy: true, error: '' });
      const now = new Date();
      const audioTranscripts = Object.fromEntries(draftAudio.filter((a) => a.transcript).map((a) => [a.id, a.transcript]));
      const res = await callJournal('add', {
        text: trimmed,
        day: localDay(now),
        time: localTime(now),
        prompt: state.server?.journal?.todayPrompt || '',
        pictureIds: draftPictures.map((p) => p.id),
        audioIds: draftAudio.map((a) => a.id),
        audioTranscripts,
        links: draftLinks.map(({ url, title }) => ({ url, title })),
      });
      if (res?.ok) {
        revokeDraftAudioUrls();
        set({
          isBusy: false,
          isFolded: true,
          showLinkInput: false,
          draftPictures: [],
          draftAudio: [],
          draftLinks: [],
        });
        core.setToast?.('Saved to today’s journal.', false);
      } else {
        set({ isBusy: false });
      }
      return Boolean(res?.ok);
    },

    async editJournalEntry(id, text) {
      const trimmed = String(text || '').trim();
      const entry = (state.server?.journal?.entries || []).find((e) => e.id === id);
      const hasAttachments = Boolean(entry?.pictures?.length || entry?.audio?.length || entry?.links?.length);
      if (!trimmed && !hasAttachments) {
        set({ error: 'An entry cannot be empty.' });
        return false;
      }
      const res = await callJournal('edit', { id, text: trimmed });
      if (res?.ok) {
        set({ editingId: '', error: '' });
        core.setToast?.('Journal entry updated.', false);
      }
      return Boolean(res?.ok);
    },

    async deleteJournalAttachment(entryId, kind, attachmentId) {
      const res = await callJournal('attachment/delete', { entryId, kind, attachmentId });
      if (!res?.ok) return;
      offerUndo(kind === 'picture' ? 'Removed picture' : kind === 'audio' ? 'Removed voice note' : 'Removed link', res.undo);
    },

    async deleteJournalEntry(id) {
      const res = await callJournal('delete', { id });
      if (res?.ok) offerUndo('Deleted journal entry', res.undo);
    },

    async exportJournal() {
      const entries = state.server?.journal?.entries || [];
      const byDay = new Map();
      for (const entry of entries) {
        if (!byDay.has(entry.day)) byDay.set(entry.day, []);
        byDay.get(entry.day).push(entry);
      }
      const days = [...byDay.keys()].sort((a, b) => b.localeCompare(a));
      const md = days.length
        ? `${days.map((day) => {
          const items = byDay.get(day).sort((a, b) => a.at - b.at);
          return `# ${day}\n\n${items.map((e) => {
            const parts = [`## ${e.time}`];
            if (e.prompt) parts.push(`*${e.prompt}*`);
            if (e.text) parts.push(e.text);
            for (const p of e.pictures || []) parts.push(`[Picture: ${p.name}]`);
            for (const a of e.audio || []) {
              parts.push(`[Voice note: ${a.name}]${a.transcript ? `\n\n> ${a.transcript.replace(/\n/g, '\n> ')}` : ''}`);
            }
            if ((e.links || []).length) {
              parts.push(e.links.map((l) => `- [${l.title || l.url}](${l.url})`).join('\n'));
            }
            return parts.join('\n\n');
          }).join('\n\n')}`;
        }).join('\n\n---\n\n')}\n`
        : '# Journal\n';
      const blob = new Blob([md], { type: 'text/markdown; charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `journal-${localDay()}.md`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      core.setToast?.('Exported journal as Markdown.', false);
    },
  };
}
