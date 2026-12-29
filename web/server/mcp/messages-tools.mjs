/** The tools for agent messages: questions, alerts and results. The server checks every field again. */
import { KINDS, MAX, PRIORITIES } from '../modules/messages/read.mjs';

const text = (maxLength, description, minLength = 0) => ({ type: 'string', minLength, maxLength, description });

const repliesSay = (replies) => (replies.length
  ? `The person answered ${replies.length === 1 ? 'a question' : `${replies.length} questions`} that you have not confirmed: ${replies.map(({ n }) => n).join(', ')}. Follow the answer, then confirm via send_message with "confirm": [${replies.map(({ n }) => n).join(', ')}].`
  : '');

/** @param {{ client: any, markContent: (content: unknown) => string, annotations: { READ_ONLY: object, CHANGES: object } }} options */
export const createMessageTools = ({ client, markContent, annotations: { READ_ONLY, CHANGES } }) => [
  {
    door: 'none',
    definition: {
      name: 'send_message',
      title: 'Send a message to the person',
      description:
        'Leave a question, an alert or a result for the person in Counterphase. Use sparingly: only when you genuinely need a decision, have an important alert, or finished a meaningful piece of work (never for every routine step). ' +
        'Choose a stable "id" and repeat it to update the same message (never creating a duplicate). Name "revision" when changing an existing message. ' +
        'For a question, provide up to 4 short "answers" or leave them out for free text. You can also pass "confirm" with reply numbers you have handled.',
      inputSchema: {
        type: 'object',
        properties: {
          id: text(MAX.id, 'A short name that you choose and repeat, such as "deploy-choice"', 1),
          revision: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: 'When updating an existing message: the revision you saw last. Omit for a new message' },
          kind: { type: 'string', enum: [...KINDS], description: 'question, alert, or result. Required for a new message' },
          priority: { type: 'string', enum: [...PRIORITIES], description: 'normal (default) or urgent' },
          title: text(MAX.title, 'Short clear headline. Required for a new message', 1),
          text: text(MAX.text, 'Plain text details (no markup). Optional'),
          project: text(MAX.project, 'Project name this message is about. Optional'),
          statusLine: text(MAX.statusLine, 'Matching line from STATUS.md so a question appears once. Optional'),
          link: text(MAX.link, 'Relevant https:// web address. Optional'),
          expiresAt: text(40, 'When this message expires (ISO-8601 date-time, e.g. 2026-12-20T18:00:00Z, up to 30 days ahead). Optional', 1),
          answers: { type: 'array', items: text(MAX.answerLabel, 'Short answer button label', 1), minItems: 0, maxItems: MAX.answers, description: 'Up to 4 answer buttons for a question' },
          allowFreeText: { type: 'boolean', description: 'Allow a free-text reply on a question (default true when answers is empty)' },
          confirm: { type: 'array', items: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER }, minItems: 1, maxItems: MAX.confirmAtOnce, description: 'Numbers of replies from get_replies that you have collected' },
        },
        additionalProperties: false,
      },
      annotations: { title: 'Send a message to the person', ...CHANGES, idempotentHint: true },
    },
    async run(args, signal) {
      const result = await client.sendMessage(args, signal);
      if (result.queued) {
        return [[
          `Kept, not delivered yet. Counterphase is not running; "${args.id}" is waiting in the local queue (${result.queued} queued) and will be sent when Counterphase starts.`,
          ...(result.notes || []),
        ].filter(Boolean).join('\n')];
      }
      const { replies = [], stored, confirmed = [], refused, notes = [] } = result;
      const said = [
        stored && `Stored: ${stored.id} (revision ${stored.revision}, ${stored.state}).`,
        confirmed.length && `Confirmed replies: ${confirmed.join(', ')}.`,
      ].filter(Boolean);
      const no = refused ? [`Not stored: ${refused.id}. ${refused.why}`] : [];
      const read = { ...(replies.length ? { replies } : {}), ...(refused?.now ? { present: refused.now } : {}) };
      return [
        [repliesSay(replies), said.join(' ') || (no.length ? '' : 'Nothing was changed.'), ...no, ...notes].filter(Boolean).join('\n'),
        ...(Object.keys(read).length ? [markContent(read)] : []),
      ];
    },
  },
  {
    door: 'none',
    definition: {
      name: 'get_replies',
      title: 'Read replies to your messages',
      description:
        'Check for answers the person left to your questions in Counterphase, and see the messages you sent with their ids, revisions and states. ' +
        'Call this at the start of a conversation before continuing work. Confirm handled reply numbers via send_message with "confirm".',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      annotations: { title: 'Read replies to your messages', ...READ_ONLY },
    },
    async run(_args, signal) {
      const { replies = [], messages = [], notes = [] } = await client.getReplies(signal);
      return [
        [
          repliesSay(replies),
          `Waiting replies: ${replies.length}. Your messages: ${messages.length}.`,
          ...notes,
        ].filter(Boolean).join('\n'),
        markContent({ replies, messages }),
      ];
    },
  },
];
