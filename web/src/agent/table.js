/**
 * What an agent may press, choose and fill in on the page. The one list for Ask and for agents outside Counterphase.
 *
 * - `see`: shows something else. Nothing is kept, sent or paid.
 * - `do`: changes something that Undo takes back.
 * - `asks`: the person gets a card and presses it themselves.
 * - `person`: only the person. The agent doesn't get a way to press it.
 * - `item`: belongs to an item. The agent uses its tool for items, so that it never counts as the taste of the person.
 *
 * What is not in here is for the person only. A test fails when an action, a form or a field of the page is missing.
 * Read before adding: something that can carry words out of Counterphase (an address, a search on a website, an invitation)
 * is never `see` or `do`.
 */
const words = (text) => text.trim().split(/\s+/);
const table = (groups) => Object.freeze(Object.fromEntries(Object.entries(groups).flatMap(([may, names]) => words(names).map((name) => [name, may]))));

export const PRESS = table({
  see: `
    ask-more nav back-to-playing open-find close-find drop-filter toggle-filter fold-group show-whole set-density set-overall-amount filter-status clear-search toggle-shortcuts close-shortcuts select-item open-report open-tray catch-up catch-up-more
    show-hidden toggle-panel hide-side-panel show-side-panel open-panel fold-widget open-note toggle-quick-note toggle-pins toggle-rest next-page back-to-brief brief-reply-close next-greeting missed-open open-need open-mail-reading brief-catch-up
    brief-row-open brief-row-close brief-row-go brief-longer brief-weather brief-media-play brief-topic-open topic-toggle topic-item brief-trending-all brief-show-new open-newer
    show-new-in-feed show-topic feed-look feed-presentation sorting-update-list social-network favourites-only media-kind clear-feed-source flow-next flow-first show-all-of-feed toggle-trending-more fold-trending dismiss-trending-notice open-hidden expand-run toggle-more-group
    mail-more mail-box mail-find mail-rest mail-unfold mail-look mail-look-close mail-presentation mail-newsletter-view mail-answer mail-write mail-show-tracking mail-close draft-quote draft-cc draft-expand draft-collapse reply-box-fields reply-box-full open-outbox-draft mail-just-in
    calendar-view calendar-day calendar-step calendar-today agenda-key jump-to-day add-entry add-on-day add-at open-entry close-card edit-entry open-linked open-form form-kind line-kind
    more-topic more-author more-again more-open
    open-section clear-settings-search toggle-composer close-detail open-text-look open-focus leave-focus focus-next toggle-highlights open-highlight saved-view saved-sort saved-clear-filters open-library library-tab library-kind resume-item retry-article
    pod-play reopen-video open-player-pill pod-chapter-prev pod-chapter-next media-play-again pod-skip pod-seek pod-speed play-queued pod-close pod-minimise pod-show-video progress-view progress-open progress-more progress-help fold-work open-ask-source
    brief-add-reminder brief-shape-try add-item-note notes-folder-menu toggle-msg-results msg-expand-agent open-what-it-does try-place open-first-brief
    tracking-open-panel tracking-toggle-delivered tracking-toggle-receipts tracking-more-receipts tracking-toggle-returns tracking-open-mail open-shortcuts-settings`,
  do: 'mail-reply tick-reminder tick-task task-today task-later queue-add queue-remove catch-up-next brief-media-queue media-mark-played switch-look settings-theme brief-done-reminder draft-unattach mattered missed-do',
  asks: `
    mail-archive-all mail-archive-alerts mail-archive-message mail-noted mail-summarise mail-pictures draft-bin remove-entry take-suggestion drop-suggestion dismiss-waiting do-need focus-done
    complete-task-app open-task-add task-proposal-take task-proposal-drop
    save-note-edit keep-proposal drop-proposal server-refresh toggle-widget choose-tree water-tree hide-topic show-trending
    change-item-note remove-item-note save-to-notes focus-save-notes retry-notes-folder propose-goal`,
  item: 'done later save pin add-to-brief more less brief-row-done brief-row-save mail-newsletter-save catch-up-done',
  person: `
    more-newer more-x
    toggle-sidebar edit-glance brief-edition-slot brief-toggle-priorities brief-short-read brief-edition-reply brief-reply brief-reply-send brief-edition-retry brief-refresh brief-row-reply brief-row-send brief-row-again brief-row-suggest brief-row-more brief-item-longer brief-item-shorter focus-ask focus-ask-close focus-stay focus-go brief-more brief-less brief-topic-more brief-topic-less brief-edition-useful brief-edition-not-useful mail-quick-reply mail-reply-dictate show-saved-note settings-index library-remove-history library-clear-history
    context-open context-close summarise-item summary-longer summary-shorter summary-ask summary-retry summary-open summary-minimise ask-bar-open ask-bar-close
    note-open note-close note-retry note-edit note-edit-done note-save note-copy note-choose-folder note-open-ai
    media-act media-summarise media-export media-save
    focus-timer-toggle focus-sound-open focus-summarise focus-read-aloud focus-read-aloud-stop focus-read-aloud-speed focus-export-markdown
    feed-select-mode feed-select-row feed-act-selected feed-archive-all
    mail-select-mode mail-select-row mail-clear-selection mail-act-selected mail-inbox-look mail-inbox-arrivals mail-newsletter-views mail-highlight-reply mail-copy-code copy-quick-note
    mail-follow-up mail-follow-up-open mail-follow-up-cancel
    assist-suggest assist-intent assist-style assist-fresh assist-cancel smart-action smart-dismiss
    draft-preview draft-insert draft-close draft-bcc draft-remove-person draft-discard-confirm story-play-excerpt
    mail-reply-all mail-forward mail-forward-without-files
    projects-expand projects-ask-start projects-keep-active-toggle projects-previous-show projects-previous-hide projects-archive-restore projects-archive-cancel
    draft-send draft-send-online draft-send-archive draft-again draft-unsend draft-cancel draft-look draft-arrived draft-both draft-theirs draft-everyone draft-checked draft-person mail-save mail-pictures-always mail-folder-refresh mail-detail-retry mail-thread-latest mail-reload mail-search-retry
    take-result open-menu part-menu undo dismiss-toast feel-reason forget-felt put-off pick-calendar-view toggle-calendar toggle-list ask-about-line open-queue task-menu project-menu
    return-to-demo dismiss-snapshot-error live-refresh live-disconnect retry-sorting sort-now reload-page choose-place remove-place use-location hide-widget reset-glance remove-clock remove-countdown close-learning-row answer-learning-row widget-inline-open widget-inline-close widget-clock-pick
    toggle-interests-editor add-suggested-interest remove-interest reset-interests undo-interests add-suggestion dismiss-suggestion remove-less
    save-rule drop-rule edit-rule change-rule open-proposal decline-proposal mute-word
    record-shortcut cancel-shortcut-recording swap-shortcut reset-shortcut reset-all-shortcuts undo-shortcuts
    load-taste open-taste show-all-taste open-evidence reset-learning less-taste wrong-taste right-taste forget-taste forget-taste-actions part-subjects load-labels clear-labels remove-label-rule
    delete-note open-ai open-ai-daily open-sources open-browser open-mail open-people connect-account connect-mail connect-calendar open-phone open-x x-retry open-setting run-setting switch-setting
    toggle-module toggle-section move-module remove-private-rule always-private unmark-private close-customization toggle-customization-advanced trigger-import trigger-config-file
    load-config-example clear-customization-review apply-customization undo-customization reset-customization reset-demo
    approve-agent remove-agent mute-agent page-agent name-agent keep-agent-name
    load-kept undo-change forget-change show-all-changes clear-cache clear-reading-caches clear-saved clear-history look-at-backup export-everything delete-all-data
    start-retry start-next start-skip-ai start-skip-sources start-back start-steps start-take start-part start-more start-topic start-suggest start-page start-account-agent start-account-shared start-app-password start-starter start-apple-connect start-todoist-test start-sign-in start-sign-in-stop start-pick start-mark start-use-setup start-prepare start-all-sources start-import start-source start-look-again start-ai-settings
    start-location start-model start-remove-priority start-discard-priorities start-save-priorities start-open-feed start-open-mail start-begin start-without-ai start-finish start-close show-x-post show-x-frame show-x-always open-post-picture pod-load-transcript pod-open-transcript pod-transcribe pod-transcribe-cancel pod-transcribe-close pod-auto-on pod-auto-off library-remove-saved library-remove-progress library-clear-history first-read remove-highlight note-highlight ask-note-topic download-highlights get-speech-model stop-speech-model remove-speech-model pod-captions
    notes-browse notes-cancel notes-back ask-notes-folder ask-notes-folder-text
    open-ask topic-ask ask-trending ask-new ask-grow ask-return ask-stop ask-again ask-example ask-suggestion ask-undo ask-yes ask-no ask-save-text ask-copy-text ask-rule ask-no-rule ask-choose ask-play-queue ask-queue-edit ask-drop-open ask-add ask-drop ask-drop-passage ask-drop-results ask-only ask-eye ask-guard ask-model ask-transcript ask-delete ask-restore
    progress-toggle progress-folders progress-remove progress-copy-prompt progress-rules-add progress-rules-remove progress-ask-start progress-card-menu open-project-chooser close-project-chooser forget-lost stop-list work-yes
    work-dll-edit work-dll-flag work-dll-cancel progress-dll-edit progress-dll-flag progress-dll-cancel
    signature-use signature-change signature-later mail-signature-use mail-signature-switch mail-add-attach-folder mail-remove-attach-folder draft-attach work-copy-prompt brief-ticket-pass brief-ticket-qr brief-setup-tasks brief-setup-projects brief-setup-journal brief-journal-share brief-journal-start brief-connect-agent brief-hide-getting-started brief-dismiss-getting-started-step brief-show-getting-started
    open-journal journal-open journal-edit-start journal-edit-cancel journal-delete journal-export
    journal-files-toggle journal-open-folder start-journal start-journal-window start-journal-enable journal-invite-start journal-add-picture journal-add-audio journal-record-audio journal-stop-audio journal-cancel-audio journal-toggle-link journal-remove-draft-picture journal-remove-draft-audio journal-remove-draft-link journal-open-picture journal-close-lightbox journal-delete-attachment journal-transcribe-audio
    msg-answer msg-dismiss msg-remove msg-undo agent-urgent msg-notices-on msg-notices-detail missed-answer missed-not-important
    session-source-toggle session-dismiss session-open-folder session-refresh section-refresh
    view-next-feed-arrival refresh-trending find-new-trending star-source star-author manage-favourites edit-favourites remove-favourite for-you-tell-agent
    toggle-translation
    people-load people-open people-favourite open-people-why people-important people-not-important people-family people-not-family people-accept-join people-dismiss-join people-split people-forget people-pause people-resume people-off people-on people-reset
    load-goals preview-goal-proposal confirm-goal decline-goal discard-goal-preview toggle-goal remove-goal load-overrides select-override-file reload-overrides undo-override confirm-override decline-override
    update-show-command update-copy update-later update-check report-problem-open report-problem-close report-problem-copy report-problem-save
    connectivity-retry account-reconnect account-retry dismiss-ai-banner dismiss-first-brief-bar hide-without-ai
    tracking-refresh tracking-clear-delivered tracking-received tracking-not-arrived tracking-hide tracking-undo tracking-dismiss-undo tracking-cancel-rename tracking-more tracking-copy-code
    open-task-apps-settings todoist-test todoist-refresh todoist-disconnect todoist-private apple-reminders-connect apple-reminders-refresh apple-reminders-disconnect apple-reminders-private close-task-add social-like social-boost social-reply social-reply-cancel social-reply-send share-close share-mail share-compose share-back share-copy share-system share-send share-connect catch-up-fold catch-up-fold-all
    reminder-menu reminders-all-today close-reminder-dialog
    get-article pod-window`,
});

/** The button that sends a form off. */
export const FORMS = table({
  asks: 'new-note-form quick-note-form cal-line-form cal-form add-task goal-form',
  person: `reader-ask-form translate-context usage-limit ask-review start-priorities start-todoist-connect context-plan agent-name-form interest-form rule-form rule-words-form taste-same-form label-rule-form override-form customization-form place-form clock-form countdown-form glance-clock-form glance-countdown-form progress-add-form project-chooser-form work-file ask-form start-add brief-journal-form journal-edit-form notes-folder-form msg-reply-form journal-files-form journal-link-form favourites-add-form work-dll-edit-form work-dll-flag-form progress-dll-edit-form progress-dll-flag-form tracking-rename-form todoist-connect-form task-add-form reminder-row-form glance-reminder-form`,
});

/** Choices and ticks that count at once, by their `data-action`. */
export const CHOICES = table({
  see: 'saved-filter',
  do: 'draft-account form-all-day form-start pod-scrub',
  person: 'read-language ask-review-date usage-monthly-change intelligence-choice start-account-privacy feed-type projects-archive-search change-setting module-tab show-part brief-name mail-sign-as mail-signature celebrate birthday calendar-new calendar-tone weather-unit progress-share work-list-agent close-section work-scope share-work start-work-consent start-agent-consent start-main-model start-role start-experience-limit start-automatic-limit start-subscription-pause start-journal-share agent-notice-level msg-quiet-start msg-quiet-end session-reminder-minutes draft-file-input journal-picture-input journal-audio-input people-agent-access task-add-provider reminders-new-app reminders-new-list tab-reason',
});

/** Fields by their id. `mail` is for addresses: only the tool for mail writes there, because it never guesses one. */
export const FIELDS = table({
  see: 'search-input settings-search transcript-search-input find-input feed-source-find',
  do: 'draft-subject draft-text cal-line quick-note note-composer-title note-composer-body note-edit-title note-edit-body per-item-note-input goal-input',
  mail: 'draft-to draft-cc',
  person: 'draft-bcc draft-instruction assist-say customization-json-input ask-input override-jsonc-input glance-clock-input glance-reminder social-reply-text share-post-text',
});
/** The fields of the form for an event or a reminder have names. Saving it is a card. */
const CALENDAR_NAMES = words('title day start end until place note repeat alert kind calendar');

const NEVER_TYPES = words('password file hidden');
const SECRET_RE = /pass|secret|token|\bkey\b|[-_]key|key[-_]|\bpin\b|\bcode\b/i;

/** @param {Element | null} el @returns {'see' | 'do' | 'asks' | 'item' | 'mail' | 'person'} */
export function mayTouch(el) {
  if (!el?.matches) return 'person';
  const own = (list, name) => (name && Object.hasOwn(list, name) ? list[name] : 'person');
  if (el.matches('input, textarea, select, mail-body-editor')) {
    const field = /** @type {HTMLInputElement} */ (el);
    if (isSecret(field)) return 'person';
    if (field.dataset.action) return own(CHOICES, field.dataset.action);
    if (Object.hasOwn(FIELDS, field.id)) return FIELDS[field.id];
    return field.form?.id === 'cal-form' && CALENDAR_NAMES.includes(field.name) ? 'do' : 'person';
  }
  if (el.matches('[data-action]')) return own(PRESS, /** @type {HTMLElement} */ (el).dataset.action);
  if (el.matches('button[type="submit"]')) return own(FORMS, /** @type {HTMLButtonElement} */ (el).form?.id);
  return el.matches('summary') ? 'see' : 'person';
}

/** Never described, never filled in, whatever the lists say. @param {HTMLInputElement} field */
export const isSecret = (field) => NEVER_TYPES.includes(field.type) || SECRET_RE.test(`${field.id} ${field.name} ${field.autocomplete}`);
