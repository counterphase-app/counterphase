/** What the person calls the modules. The server only knows their ids. */
export const MODULE_NAMES = Object.freeze({
  mail: 'Mail', calendar: 'Calendar', reminders: 'Reminders', notes: 'Notes', feeds: 'Articles', youtube: 'YouTube', social: 'Social', podcasts: 'Podcasts', progress: 'Agent progress',
});

export function kindLabel(kind) {
  switch (kind) {
    case 'mail':
      return 'Mail';
    case 'reading':
      return 'Reading';
    case 'podcast':
      return 'Podcast';
    case 'video':
      return 'Video';
    case 'social':
      return 'Post';
    case 'event':
      return 'Event';
    case 'note':
      return 'Note';
    default:
      return 'Item';
  }
}
