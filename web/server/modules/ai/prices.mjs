/**
 * The models that are offered for a key, with what they cost: US dollars for a million tokens, as [in, out].
 *
 * Read on the pages of the providers on 14 December 2026. They can change, so a sum made from them is always called
 * "about". The first model of each is the smallest one that sorts well, and is used unless the person chooses another.
 */
export const PRICES_READ_ON = '2026-12-14';

export const CLOUD_MODELS = Object.freeze({
  anthropic: { 'claude-haiku-5-5': [0.1, 0.5], 'claude-sonnet-5-5': [2, 10], 'claude-opus-5-5': [4, 20] },
  openai: { 'gpt-6-luna': [0.1, 0.5], 'gpt-6.2-sol': [2, 10], 'gpt-6.3-astra': [8, 40] },
  google: { 'gemini-3.5-flash-lite': [0.3, 2.5], 'gemini-4-hydrogen': [1.5, 7.5], 'gemini-4-neon': [3, 15] },
  // Reports the cost of each answer itself.
  openrouter: { 'openai/gpt-6-luna': [0.1, 0.5], 'anthropic/claude-haiku-5.5': [0.1, 0.5], 'google/gemini-3.5-flash-lite': [0.3, 2.5] },
});

export const defaultModel = (provider) => Object.keys(CLOUD_MODELS[provider] || {})[0];

/**
 * @param {{ provider: string, model: string }} choice
 * @param {Record<string, [number, number]>} own   What the person entered, by `provider:model`
 * @returns {[number, number] | null}
 */
export const priceOf = ({ provider, model }, own = {}) => own[`${provider}:${model}`] || CLOUD_MODELS[provider]?.[model] || null;
export const costOf = ([tokensIn, tokensOut], [priceIn, priceOut]) => (tokensIn * priceIn + tokensOut * priceOut) / 1_000_000;
