/**
 * Replaceable data adapter contract for the Counterphase web client.
 *
 * Any future live or local-bridge backend (for example a local Counterphase
 * daemon or Tailscale companion endpoint) only needs to implement this
 * interface and pass it into `createStore(adapter)`.
 *
 * @typedef {'mail' | 'reading' | 'podcast' | 'video' | 'social' | 'event' | 'note'} ItemKind
 * @typedef {'active' | 'later' | 'done'} ItemStatus
 * @typedef {'lifted' | 'normal'} ItemPriority
 *
 * @typedef {Object} ContextChip
 * @property {string} label
 * @property {'amber' | 'teal' | 'violet' | 'blue' | 'coral' | 'green' | 'grey'} [tone]
 *
 * @typedef {Object} TranscriptCue
 * @property {number} [timeSec]
 * @property {number} [endSec]
 * @property {string} [speaker]
 * @property {string} text
 *
 * @typedef {Object} CounterphaseItem
 * @property {string} id
 * @property {ItemKind} kind
 * @property {string} sourceLabel
 * @property {string} author
 * @property {string} [authorHandle]
 * @property {string} avatarInitials
 * @property {'amber' | 'teal' | 'violet' | 'blue' | 'coral' | 'green' | 'rose'} avatarTone
 * @property {string} title
 * @property {string} gist                Counterphase-voice one-line summary
 * @property {string} [why]               Reason an item is surfaced in Today
 * @property {string} body                Full plain text (paragraphs separated by \n\n)
 * @property {string} timestampLabel      Human-readable local display timestamp
 * @property {number} sortOrder           Stable initial ordering index
 * @property {ItemPriority} priority
 * @property {ItemStatus} status
 * @property {boolean} saved
 * @property {boolean} pinned
 * @property {boolean} [read]             Opened before (server mode only)
 * @property {string} [savedBucket]       'top-picks' | 'coming-up' | 'someday'
 * @property {ContextChip[]} chips
 * @property {string} [userNote]          Per-item personal note attached by user
 * @property {string} [attachmentName]    Mail attachment label (metadata only)
 * @property {string} [readTimeLabel]     Reading item duration
 * @property {string[]} [keyPoints]       Reading item highlights / takeaways
 * @property {string} [sourceUrl]         Validated external http/https URL (optional)
 * @property {number} [durationSec]       Podcast episode length in seconds
 * @property {number} [positionSec]       Podcast or video playback resume position in seconds
 * @property {boolean} [watched]          A video played to near the end
 * @property {TranscriptCue[]} [transcript]
 * @property {string} [transcriptRevision]  Current publisher transcript, one made on the server's computer, or a video's captions, available on request
 * @property {number} [transcriptMadeAt]    When the server's computer made it, or fetched a video's captions. Without it the transcript is the publisher's
 * @property {boolean} [noTranscriptWay]     An episode or video without a transcript that none can be made for now
 * @property {{ url: string, mimeType: string, durationSec?: number, chapters?: { startSec: number, title: string }[], chaptersUrl?: string }} [media]
 * @property {Record<string, string | number | boolean>} [extra]   Details from a server source
 *
 * @typedef {Object} AdapterInfo
 * @property {string} id
 * @property {'demo' | 'snapshot' | 'live' | 'server'} mode
 * @property {boolean} isLive
 * @property {boolean} [readOnly]
 * @property {string} label
 * @property {string} detail
 * @property {string} [fileName]
 * @property {string} [formatLabel]
 * @property {string} [importedAtLabel]
 * @property {boolean} [truncated]
 *
 * @typedef {Object} AdapterSnapshot
 * @property {AdapterInfo} info
 * @property {string} briefDateLabel
 * @property {string} greeting
 * @property {string} atAGlance
 * @property {CounterphaseItem[]} items
 *
 * @typedef {Object} DataAdapter
 * @property {() => AdapterInfo} getInfo
 * @property {() => Promise<AdapterSnapshot>} load
 * @property {(items: CounterphaseItem[]) => Promise<void>} saveItems
 * @property {() => Promise<AdapterSnapshot>} reset
 */

export const VALID_KINDS = Object.freeze(['mail', 'reading', 'podcast', 'note']);
/** `counterphase serve` has more kinds. The same list as `ITEM_KINDS` in server/contract.mjs. */
export const SERVER_KINDS = Object.freeze([...VALID_KINDS, 'video', 'social', 'event']);
export const VALID_STATUSES = Object.freeze(['active', 'later', 'done']);

/**
 * Shallow-validates that an object satisfies the minimum DataAdapter contract.
 * @param {any} adapter
 * @returns {DataAdapter}
 */
export function assertAdapter(adapter) {
  const required = ['getInfo', 'load', 'saveItems', 'reset'];
  for (const method of required) {
    if (!adapter || typeof adapter[method] !== 'function') {
      throw new Error(`Invalid DataAdapter: missing method "${method}"`);
    }
  }
  return adapter;
}

/**
 * Deep clones plain JSON-safe data so callers cannot mutate adapter internals.
 * @template T
 * @param {T} value
 * @returns {T}
 */
export function cloneData(value) {
  return structuredClone(value);
}
