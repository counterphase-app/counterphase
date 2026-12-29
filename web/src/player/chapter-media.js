/** Enclosures already stored before embedded chapters were supported need no migration. */
export const mayHaveId3Chapters = (media) => Boolean(media?.url && (
  /^audio\/(mpeg|mp3|x-mp3|mpg)$/i.test(media.mimeType || '') || /^[^?#]*\.mp3(?:[?#]|$)/i.test(media.url)
));
