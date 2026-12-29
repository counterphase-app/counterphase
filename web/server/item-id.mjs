import crypto from 'node:crypto';

/** The id of an item from a source module, the same each time that the source lists it. @param {string} sourceId @param {string} externalId */
export const itemIdOf = (sourceId, externalId) => `src-${crypto.createHash('sha256').update(`${sourceId}\n${externalId}`).digest('hex').slice(0, 24)}`;
