const FILE_OR_ADDRESS = /\.(?:png|jpe?g|gif|webp|avif|svg|bmp)$|^(?:https?:|www\.|cid:)/i;
const SAYS_NOTHING = /^(?:an? |the )?(?:image|img|picture|pic|photo|graphic|logo|icon|banner|spacer|pixel|placeholder|untitled|blank|empty)[\s\d_-]*$/i;

/** The words of a sender for a picture that is not there, or nothing when they are a file name, "image" and the like. */
export function meaningfulAlt(alt) {
  const words = String(alt || '').trim();
  return words.length > 1 && /\p{L}/u.test(words) && !FILE_OR_ADDRESS.test(words) && !SAYS_NOTHING.test(words) ? words : '';
}
