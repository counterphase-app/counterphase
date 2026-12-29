/** Recipients of a reply to the visible participants of one message. */
import { usableAddress } from './compose.mjs';

const addressKey = (value = '') => {
  const address = usableAddress(value);
  return address === 'letters' ? '' : address.toLowerCase();
};

/** The sending address and any email address used to sign in to a connected mailbox. */
export function replyIdentities(signIns) {
  return new Set(signIns.flatMap(({ address, user }) => [addressKey(address), addressKey(user)]).filter(Boolean));
}

export function replyAllPeople({ from, to = [], cc = [] }, replyTo, identities, isSent) {
  const sender = addressKey(from.address);
  const seen = new Set(identities);
  if (isSent && sender) seen.add(sender);
  const keep = (people) => people.filter(({ address }) => {
    const key = addressKey(address);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  const isMine = isSent || identities.has(sender);
  const destinations = isMine ? [] : replyTo.length ? replyTo : [from];
  return {
    to: keep([...destinations, ...to]),
    cc: keep(cc),
    isElsewhere: !isMine && replyTo.some(({ address }) => addressKey(address) !== sender),
  };
}
