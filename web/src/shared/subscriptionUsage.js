export const DEFAULT_SUBSCRIPTION_PAUSE_PERCENT = 75;
export const SUBSCRIPTION_PAUSE_OPTIONS = Object.freeze([25, 50, 60, 70, 75, 80, 85, 90, 95]);

export const isSubscriptionPausePercent = (value) => SUBSCRIPTION_PAUSE_OPTIONS.includes(value);
export const subscriptionPausePercentOf = (value) => isSubscriptionPausePercent(value) ? value : DEFAULT_SUBSCRIPTION_PAUSE_PERCENT;
