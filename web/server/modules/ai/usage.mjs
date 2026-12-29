/** What clients are told about what is left and what was used. Facts only. A figure that is not known is missing. */
import { CLIS, LOCAL_SERVERS } from '../../ai-detect.mjs';
import { PROVIDERS } from '../../credentials.mjs';
import { usesNow } from './jobs.mjs';
import { dayOf } from './limits.mjs';
import { CLOUD_MODELS, costOf } from './prices.mjs';
import { WARN_SHARE } from './meter.mjs';

/** @param {import('./index.mjs').Desk} desk */
export function createUsage(desk) {
  const { data, now } = desk;

  /** Every AI that is chosen for something, once. */
  function ais() {
    const { ai, aiFor = {}, aiBackup, aiBackupFor = {} } = desk.config;
    const chosen = [ai, ...usesNow().map((use) => aiFor[use]), aiBackup, ...Object.values(aiBackupFor)].map(desk.describe).filter((one) => one?.supported);
    const all = [...chosen, ...switchedTo().filter((one) => !chosen.some(({ account }) => account === one.account))];
    return [...new Map(all.map((one) => [one.account, one])).values()];
  }

  /** Providers that a conversation of Ask was switched to this month, also when Settings chooses them for nothing. */
  function switchedTo() {
    const month = desk.meter.month();
    const accounts = Object.entries(data.days).filter(([key]) => key.startsWith(month))
      .flatMap(([, day]) => Object.keys(day).filter((account) => day[account].ask));
    return [...new Set(accounts)].map((account) => {
      if (Object.hasOwn(CLIS, account)) return desk.describe({ type: 'cli', cli: account, model: 'default' });
      if (Object.hasOwn(LOCAL_SERVERS, account)) return desk.describe({ type: 'local', server: account, model: '' });
      return Object.hasOwn(PROVIDERS, account) ? desk.describe({ type: 'api', provider: account, model: 'default' }) : null;
    }).filter((one) => one?.supported);
  }

  function describe(ai) {
    const { at = 0, list } = data.windows[ai.account] || {};
    // After a reset the old figure says nothing.
    const isCurrent = ({ resetsAt }) => (resetsAt ? resetsAt > now() : now() - at < 24 * 3_600_000);
    const windows = (list || []).filter(isCurrent).map(({ name, used, left, resetsAt }) => ({ name, ...(used === undefined ? { left } : { leftShare: Math.max(0, 1 - used) }), ...(resetsAt ? { resetsAt } : {}) }));
    const pause = desk.limits.blockedBy(ai, { isAsked: true }) || desk.limits.blockedBy(ai);
    return {
      id: ai.account, label: ai.label,
      kind: ai.staysLocal ? 'local' : ai.isBilled ? 'key' : 'plan',
      ...(windows.length ? { windows, checkedAt: at } : {}),
      ...(pause ? { pause: { message: pause.message, ...(pause.until ? { until: pause.until } : {}) } } : {}),
      today: desk.meter.total(`usage-${dayOf(now())}`, { account: ai.account }),
      month: desk.meter.total(desk.meter.month(), { account: ai.account }),
    };
  }

  function overview({ isPerson = true } = {}) {
    const monthly = desk.meter.monthly();
    const spent = desk.meter.spent();
    const savedToday = desk.agentFirst?.savedToday?.() || 0;
    const savedByJob = desk.agentFirst?.metrics?.().calls?.savedByJob || {};
    return {
      ais: ais().map(describe),
      dailyLimit: desk.allowance?.limit(desk.limits.provider('read')),
      uses: usesNow().map((use) => ({ use, today: desk.meter.total(`usage-${dayOf(now())}`, { use }), month: desk.meter.total(desk.meter.month(), { use }) })),
      saved: { today: savedToday, byJob: savedByJob },
      ...(monthly ? { budget: { monthly, spent, isNear: spent >= monthly * WARN_SHARE, resetsAt: desk.meter.nextMonth() } } : {}),
      ...(isPerson ? {
        history: Array.from({ length: 31 }, (_, offset) => {
          const date = new Date(now());
          date.setDate(date.getDate() - offset);
          const day = dayOf(date);
          const { byJob, inputTokens, outputTokens, totalTokens, unreported, calls, cost, bySubscriptionModel = {} } = desk.meter.report(`usage-${day}`);
          const equivalents = Object.entries(bySubscriptionModel).flatMap(([key, row]) => {
            const [account, model] = key.split(':');
            const provider = account === 'claude' ? 'anthropic' : 'openai';
            const prices = Object.hasOwn(CLOUD_MODELS[provider], model) ? CLOUD_MODELS[provider][model] : null;
            return prices ? [costOf([row.inputTokens, row.outputTokens], prices)] : [];
          });
          return { day, byJob, inputTokens, outputTokens, totalTokens, unreported, calls, cost,
            ...(equivalents.length ? { subscriptionEquivalent: equivalents.reduce((sum, amount) => sum + amount, 0) } : {}) };

        }),
        today: desk.meter.report(`usage-${dayOf(now())}`),
        month: desk.meter.report(desk.meter.month()),
        lifetime: desk.meter.lifetime(),
      } : {}),
    };
  }

  return { ais, overview };
}
