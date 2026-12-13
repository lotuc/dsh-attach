/**
 * The organizer HTTP contract.
 *
 * The Host registers these paths and the store requests them; keeping the
 * strings in one module means a rename cannot leave one half pointing at a
 * dead route. The values are part of the page-facing protocol.
 */
export const STATE_PATH = '/session-organizer/state';
export const PREFS_PATH = '/session-organizer/prefs';
export const TAGS_PATH = '/session-organizer/tags';
