import { downloadText } from './download.js';
import { documentFileName } from './noteDocument.js';

/** The two kinds of file. The file is made when one is chosen. @param {() => { title: string, at: number, content: string, text: string } | null} make */
export function exportMenu(make) {
  const save = (extension, words) => () => {
    const file = make();
    if (file) downloadText({ fileName: documentFileName(file.title, file.at, extension), content: file[words] });
  };
  return {
    label: 'Export',
    entries: [
      { label: 'Markdown (.md)', note: 'With title, source, link and date', icon: 'download', act: save('md', 'content') },
      { label: 'Plain text (.txt)', icon: 'text', act: save('txt', 'text') },
    ],
  };
}
