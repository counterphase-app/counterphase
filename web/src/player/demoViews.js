import { escapeHtml, formatTime } from '../shared/html.js';
import { iconSvg } from '../shared/icons.js';
import { withMic } from '../shared/dictation/mic.js';

export function renderPodcastDetail(state, item) {
  const isPlaying = state.podcast.playingId === item.id;
  const pos = item.positionSec || 0;
  const dur = item.durationSec || 1;
  const rem = Math.max(0, dur - pos);
  const tq = state.transcriptQuery.trim().toLowerCase();
  const cues = (item.transcript || []).filter(
    (c) => !tq || c.text.toLowerCase().includes(tq) || c.speaker.toLowerCase().includes(tq),
  );

  // Highlight active cue based on current playback position
  let activeCueTime = -1;
  for (const cue of item.transcript || []) {
    if (cue.timeSec <= pos) activeCueTime = cue.timeSec;
  }

  return `
    <section class="podcast-player" aria-label="Simulated podcast player">
      <div class="pod-top">
        <div class="pod-art tone-${escapeHtml(item.avatarTone)}" aria-hidden="true">
          ${iconSvg('podcast', 30)}
        </div>
        <div class="pod-controls-wrap">
          <div class="pod-show">${escapeHtml(item.sourceLabel)} · ${formatTime(dur)}</div>
          <input
            class="pod-scrubber"
            type="range"
            min="0"
            max="${dur}"
            value="${Math.floor(pos)}"
            data-action="pod-scrub"
            data-id="${escapeHtml(item.id)}"
            aria-label="Episode playback position"
          />
          <div class="pod-times">
            <span>${formatTime(pos)}</span>
            <span>-${formatTime(rem)}</span>
          </div>
          <div class="pod-buttons">
            <button type="button" class="pill-btn compact" data-action="pod-skip" data-id="${escapeHtml(item.id)}" data-delta="-15">-15s</button>
            <button type="button" class="play-btn" data-action="pod-play" data-id="${escapeHtml(item.id)}" aria-label="${isPlaying ? 'Pause' : 'Play'}">
              ${iconSvg(isPlaying ? 'pause' : 'play', 16)}
              <span>${isPlaying ? 'Pause' : 'Play'}</span>
            </button>
            <button type="button" class="pill-btn compact" data-action="pod-skip" data-id="${escapeHtml(item.id)}" data-delta="30">+30s</button>
            <button type="button" class="pill-btn compact mono" data-action="pod-speed" title="Playback speed">${state.podcast.speed}×</button>
          </div>
          <div class="pod-demo-note">Simulated local playback timer · no remote audio stream</div>
        </div>
      </div>
    </section>

    <section class="transcript-section" aria-label="Episode transcript">
      <div class="transcript-head">
        <h3>Transcript</h3>
        ${withMic(`<input
          id="transcript-search-input"
          type="search"
          value="${escapeHtml(state.transcriptQuery)}"
          placeholder="Search transcript…"
          aria-label="Search transcript"
        />`, { ai: false })}
      </div>
      <div class="transcript-list">
        ${
          cues.length > 0
            ? cues
                .map(
                  (cue) => `
                <button
                  type="button"
                  class="cue-row ${cue.timeSec === activeCueTime ? 'is-current' : ''}"
                  data-action="pod-seek"
                  data-id="${escapeHtml(item.id)}"
                  data-sec="${cue.timeSec}"
                >
                  <span class="cue-time">${formatTime(cue.timeSec)}</span>
                  <span class="cue-text"><strong>${escapeHtml(cue.speaker)}:</strong> ${escapeHtml(cue.text)}</span>
                </button>
              `,
                )
                .join('')
            : '<p class="muted-small">No transcript lines match that filter.</p>'
        }
      </div>
    </section>
  `;
}
