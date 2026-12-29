/** The file window of the browser. The field stays outside the drawn page, so that the choice arrives however long the window stays open. */
export const OPML_TYPES = '.opml,.xml,text/x-opml,application/xml,text/xml';

const inputs = new Map();

/** @param {string} accept @param {(file: File) => void} onFile */
export function pickFile(accept, onFile) {
  let input = inputs.get(accept);
  if (!input?.isConnected) {
    input = Object.assign(document.createElement('input'), { type: 'file', accept, hidden: true, tabIndex: -1 });
    input.setAttribute('aria-hidden', 'true');
    document.body.append(input);
    inputs.set(accept, input);
  }
  input.value = '';
  input.onchange = () => input.files[0] && onFile(input.files[0]);
  input.click();
}
