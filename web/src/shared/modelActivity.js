/** Plain text only. The caller escapes it at the HTML boundary. */
import { formatResumeWhen, usagePauseDetail } from './sortingStatus.js';

export function writerPause(roles, now = Date.now()) {
  const writer = roles?.writer;
  if (!writer?.message || !['attention', 'paused'].includes(writer.state)) return '';
  if (writer.reason === 'usage_pause' && writer.usagePause) {
    return `Brief writing paused. ${usagePauseDetail(writer, now)}`;
  }
  const reset = writer.resumesAt ? formatResumeWhen(writer.resumesAt, now) : '';
  const timing = reset ? (writer.reason === 'usage_pause' ? ` It resumes ${reset}.` : ` Next check ${reset}.`) : '';
  return 'Brief writing paused. ' + writer.message.replace(' Background work is paused.', '') + timing;
}

export function feedActivity(ai, roles = ai?.roles) {
  if (!Number.isInteger(roles?.rankedToday) || !ai?.label) return '';
  const count = roles.rankedToday;
  const done = count ? `${ai.label} ranked ${count} Feed ${count === 1 ? 'item' : 'items'} today.` : '';
  const state = ['paused', 'attention', 'unsupported', 'limit', 'off'].includes(ai.state) ? ai.message
    : ai.state === 'working' ? 'Processing Feed items…'
    : ai.waiting ? `${ai.waiting} waiting.` : '';
  return [done || `${ai.label} · Feed ranking`, state || (done ? '' : 'No results yet.')].filter(Boolean).join(' ');
}
