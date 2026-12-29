/**
 * The steps of a delivery that its mails state. One detector for the open mail (message.js) and the Tracking list
 * (trackingRoute.js), so the two never disagree on what a mail says.
 */
const STEPS = [
  ['Ordered', /\b(?:order (?:received|confirmed|placed)|thank you for your order)\b/i],
  ['Packed', /\b(?:order (?:was |has been )?packed|parcel (?:was |has been )?packed|out of the warehouse)\b/i],
  ['On the van', /\b(?:out for delivery|on the van)\b/i],
  ['Delivered', /\b(?:has been delivered|parcel delivered|delivery completed)\b/i],
];

/** @param {string} evidence   The words of every mail about one delivery @returns {{ label: string, complete: boolean }[]} */
export const deliverySteps = (evidence) => STEPS.map(([label, pattern]) => ({ label, complete: pattern.test(evidence) }));
