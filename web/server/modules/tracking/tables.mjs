/**
 * Local marks and cached answers for parcel tracking (`tracker_state`).
 * Nothing here touches a mailbox.
 */
export const TRACKING_TABLES = 'CREATE TABLE IF NOT EXISTS tracker_state (id TEXT PRIMARY KEY, data TEXT NOT NULL);';
