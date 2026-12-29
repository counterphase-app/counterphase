/** One text as a file, through the browser's own download. The person's own action, and nothing leaves this computer. */
const TYPES = { md: 'text/markdown', txt: 'text/plain' };

/** @param {{ fileName: string, content: string }} file */
export function downloadText({ fileName, content }) {
  const type = TYPES[fileName.split('.').pop()] || TYPES.txt;
  const href = URL.createObjectURL(new Blob([content], { type: `${type};charset=utf-8` }));
  const link = document.createElement('a');
  link.href = href;
  link.download = fileName;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(href), 1000);
}
