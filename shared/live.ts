/** What a live update says has changed. It never carries the data itself. */
export const LIVE_TOPICS = ['visits', 'tickets', 'schedule', 'staff', 'cash', 'stock'] as const;
export type LiveTopic = (typeof LIVE_TOPICS)[number];
