/** Stand-ins for external models & keychain, loaded only in the CLI process of shipped-tracking-live.test.mjs. */
import { registerHooks } from 'node:module';

function fixtureCredentials() {
  const entries = new Map();
  return {
    availability: async () => ({ available: true, where: 'test store' }),
    has: async (name) => entries.has(name),
    get: async (name) => entries.get(name) ?? null,
    set: async (name, value) => void entries.set(name, value),
    remove: async (name) => void entries.delete(name),
  };
}

async function fixtureFetch(input) {
  return { status: 404, url: String(input), headers: {}, body: Buffer.alloc(0) };
}

const fixtureModels = async ({ label }) => (label === 'Ollama' ? ['fixture-model'] : null);
const fixtureDetect = async () => ({ clis: [], local: [{ id: 'ollama', label: 'Ollama', models: ['fixture-model'] }] });
const answer = (value) => ({ text: JSON.stringify(value), tokens: [10, 10], model: 'fixture-model' });

async function fixtureAsk({ prompt, schema }) {
  let input;
  try {
    input = JSON.parse(prompt);
  } catch {
    return answer({});
  }
  // Mail sorting batch: deliberately mis-tags Mira/Cora/Dara as booking/confirmation to prove code guard holds.
  if (Array.isArray(input.mails)) {
    return answer({
      items: input.mails.map(({ n, subject }) => {
        if (/Out for delivery today: oak worktop/i.test(subject)) {
          return { n, group: 'reply', lane: 'matters', kind: 'order', ask: 'Be home to sign', line: 'Oak worktop arrives today 14:00–18:00; someone must sign.' };
        }
        if (/Parcel needs a delivery choice/i.test(subject)) {
          return { n, group: 'reply', lane: 'matters', kind: 'order', ask: 'Pick delivery date', line: 'Parcel did not fit; choose a new delivery date.' };
        }
        if (/Lunch with Mum/i.test(subject)) {
          return { n, group: 'reply', lane: 'matters', kind: 'confirmation', ask: 'Confirm soup', line: 'Mira asks if you can bring soup.' };
        }
        if (/decision on the rehearsal/i.test(subject)) {
          return { n, group: 'reply', lane: 'matters', kind: 'booking', ask: 'Pick slot', line: 'Cora needs your rehearsal slot choice.' };
        }
        if (/which day the bins go out/i.test(subject)) {
          return { n, group: 'reply', lane: 'matters', kind: 'none', ask: 'Which bin day?', line: 'Jonah asks which day the bins go out.' };
        }
        if (/field notebook has shipped/i.test(subject)) {
          return { n, group: 'rest', lane: 'held', kind: 'order', category: 'delivery', line: 'The parcel has shipped.' };
        }
        if (/ceramics class/i.test(subject)) {
          return { n, group: 'reply', lane: 'matters', kind: 'booking', ask: 'Keep place?', line: 'Dara asks whether to keep your ceramics place.' };
        }
        if (/check-up on/i.test(subject)) {
          return { n, group: 'reply', lane: 'matters', kind: 'booking', ask: 'Confirm check-up', line: 'Greenway Dental asks you to confirm Thursday check-up.' };
        }
        if (/Birthday plans/i.test(subject)) {
          return { n, group: 'reply', lane: 'matters', kind: 'none', ask: 'Bring table?', line: 'Ines asks if you can bring the folding table.' };
        }
        if (/table is booked/i.test(subject)) {
          return { n, group: 'rest', lane: 'held', category: 'notification', kind: 'booking', line: 'Saltmarsh Kitchen table booked.' };
        }
        if (/Pine Café/i.test(subject)) {
          return { n, group: 'rest', lane: 'held', category: 'receipt', kind: 'receipt', line: 'Pine Café receipt £6.20.' };
        }
        if (/Automated backup/i.test(subject)) {
          return { n, group: 'rest', lane: 'held', category: 'notification', kind: 'none', line: 'Backup complete.' };
        }
        if (/Winter sale/i.test(subject)) {
          return { n, group: 'news', lane: 'held', category: 'promotion', kind: 'none', line: 'Fern Cards winter sale.' };
        }
        if (/Please collect your delivery/i.test(subject)) {
          return { n, group: 'reply', lane: 'matters', category: 'delivery', kind: 'order', ask: 'Collect parcel', line: 'QuickPost parcel ready to collect.' };
        }
        if (/^(?:Ordered|Dispatched|Delivered|Delivery update):|linen throw has shipped/i.test(subject)) {
          return { n, group: 'rest', lane: 'held', category: 'delivery', kind: 'order', line: subject };
        }
        if (/Weekend hike plans/i.test(subject)) {
          return { n, group: 'reply', lane: 'matters', kind: 'none', ask: 'Confirm hike time', line: 'Ines asks if Saturday morning works for the hike.' };
        }
        return { n, group: 'good', lane: 'recent', kind: 'none', line: `About ${subject}.` };
      }),
    });
  }
  // Tracking extraction batch: deliberately mimics Haiku returning place-name items and Out for delivery / Shipped!
  if (Array.isArray(input.emails)) {
    const today = input.today || '';
    return answer({
      items: input.emails.map(({ n, mail }) => {
        if (/oak worktop/i.test(mail)) {
          return {
            n, isDelivery: true, verdict: 'parcel', kind: 'delivery',
            merchant: 'Oakline Timber', carrier: '', trackingNumber: '', orderNumber: '',
            status: 'Out for delivery', expectedDay: today, item: 'oak worktop',
          };
        }
        if (/field notebook has shipped/i.test(mail)) {
          return {
            n, isDelivery: true, verdict: 'parcel', kind: 'delivery',
            merchant: 'Parcel Service', carrier: '', trackingNumber: '7741 2290 5531', orderNumber: '',
            status: 'Shipped', expectedDay: '', item: 'Parcel tracking 7741 2290 5531',
          };
        }
        const placeMatch = /This concerns ([^.\n]+)\./i.exec(mail);
        if (/did not fit in the box/i.test(mail)) {
          return {
            n, isDelivery: true, verdict: 'parcel', kind: 'delivery',
            merchant: 'Nook Parcels', carrier: '', trackingNumber: '', orderNumber: '',
            status: n % 2 === 0 ? 'Shipped' : 'Out for delivery', expectedDay: '', item: placeMatch?.[1] || '',
          };
        }
        if (/Please collect your delivery/i.test(mail)) {
          return {
            n, isDelivery: true, verdict: 'parcel', kind: 'delivery',
            merchant: 'QuickPost', carrier: 'QuickPost', trackingNumber: 'QP8811223344', orderNumber: '',
            status: 'Ready to collect', expectedDay: today, item: '',
          };
        }
        if (/linen throw has shipped/i.test(mail)) {
          const eta = /Estimated delivery (\d{4}-\d{2}-\d{2})/i.exec(mail)?.[1] || '';
          return {
            n, isDelivery: true, verdict: 'parcel', kind: 'delivery',
            merchant: 'Linen Hall', carrier: 'DPD', trackingNumber: '', orderNumber: 'LH-5501',
            status: 'Shipped', expectedDay: eta, item: 'Linen throw',
          };
        }
        if (/BigShop/i.test(mail)) {
          const ord = /Order #(BS-\d+)/i.exec(mail)?.[1] || '';
          const quoted = /'([^'…]+)[…']/.exec(mail)?.[1]?.trim() || '';
          const isDeliv = /was delivered|was handed to/i.test(mail);
          const isDisp = /has been dispatched/i.test(mail);
          const etaIso = /Estimated delivery (\d{4}-\d{2}-\d{2})/i.exec(mail)?.[1] || '';
          let eta = etaIso;
          if (!eta && /Estimated delivery tomorrow/i.test(mail) && today) {
            const dt = new Date(`${today}T12:00:00Z`);
            dt.setUTCDate(dt.getUTCDate() + 1);
            eta = dt.toISOString().slice(0, 10);
          }
          return {
            n, isDelivery: true, verdict: 'parcel', kind: 'delivery',
            merchant: 'BigShop', carrier: isDisp ? 'DPD' : '', trackingNumber: '', orderNumber: ord,
            status: isDeliv ? 'Delivered' : isDisp ? 'Shipped' : 'Ordered',
            expectedDay: isDeliv ? '' : eta,
            item: quoted,
          };
        }
        return { n, isDelivery: false, verdict: 'other' };
      }),
    });
  }
  if (schema?.properties?.sections) return answer({ sections: [] });
  if (schema?.properties?.top) return answer({ top: [], more: [] });
  return answer({});
}

export { fixtureCredentials, fixtureFetch, fixtureAsk, fixtureModels, fixtureDetect };

if (process.env.COUNTERPHASE_TRACKING_STANDINS === '1') {
  const server = new URL('../../server/', import.meta.url);
  const substitutes = new Map([
    ['credentials.mjs', 'fixtureCredentials as createCredentialStore'],
    ['safe-fetch.mjs', 'fixtureFetch as safeFetch'],
    ['ai-detect.mjs', 'fixtureModels as listLocalModels, fixtureDetect as detectAi'],
    ['modules/ai/local-model.mjs', 'fixtureAsk as askLocalModel'],
  ].map(([file, names]) => [new URL(file, server).href, names]));
  registerHooks({
    load(url, context, nextLoad) {
      if (!substitutes.has(url)) return nextLoad(url, context);
      const source = `export * from ${JSON.stringify(url + '?tracking-original')}; export { ${substitutes.get(url)} } from ${JSON.stringify(import.meta.url)};`;
      return { format: 'module', shortCircuit: true, source };
    },
  });
}
