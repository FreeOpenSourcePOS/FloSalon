/**
 * Live updates: one connection per window to /api/live. It says which kind of thing changed, and the screens
 * that show it fetch it again. While it is down they fetch every 30 seconds instead.
 */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { LiveTopic } from '@shared/live';
import { useAuthStore } from '@/store/auth';

const GROUP_MS = 300;
const POLL_MS = 30_000;
const MAX_WAIT_MS = 30_000;
/** A shorter break is not worth telling about. */
const NOTICE_MS = 5000;

type Listener = { topics: string[]; refetch: () => void };

const listeners = new Set<Listener>();
const due = new Set<Listener>();
const watchers = new Set<() => void>();
let socket: WebSocket | null = null;
let live = true;
let attempt = 0;
let retry: number | undefined;
let group: number | undefined;
let poll: number | undefined;
let notice: number | undefined;

function setLive(value: boolean) {
  live = value;
  watchers.forEach((watcher) => watcher());
}

function refetchSoon(listener: Listener) {
  due.add(listener);
  group ??= window.setTimeout(() => {
    group = undefined;
    const now = [...due];
    due.clear();
    now.forEach((entry) => entry.refetch());
  }, GROUP_MS);
}

function connected() {
  attempt = 0;
  window.clearInterval(poll);
  window.clearTimeout(notice);
  poll = notice = undefined;
  setLive(true);
}

function connect() {
  const token = localStorage.getItem('token');
  if (socket || retry !== undefined || !token) return;
  const url = new URL(`${process.env.NEXT_PUBLIC_API_URL || '/api'}/live`, window.location.href);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  socket = new WebSocket(url);
  socket.onopen = () => socket!.send(JSON.stringify({ type: 'auth', token }));
  socket.onmessage = (event) => {
    // The server says nothing until the sign-in is accepted, and starts with every topic.
    connected();
    const { topics } = JSON.parse(event.data) as { topics: LiveTopic[] };
    listeners.forEach((listener) => { if (listener.topics.some((topic) => topics.includes(topic as LiveTopic))) refetchSoon(listener); });
  };
  socket.onclose = () => {
    socket = null;
    poll ??= window.setInterval(() => listeners.forEach(refetchSoon), POLL_MS);
    notice ??= window.setTimeout(() => setLive(false), NOTICE_MS);
    retry = window.setTimeout(() => { retry = undefined; connect(); }, Math.min(MAX_WAIT_MS, 1000 * 2 ** attempt++));
  };
}

function stop() {
  if (socket) {
    socket.onopen = socket.onmessage = socket.onclose = null;
    socket.close();
    socket = null;
  }
  window.clearTimeout(retry);
  window.clearTimeout(group);
  retry = group = undefined;
  due.clear();
  connected();
}

useAuthStore.subscribe((state, before) => { if (before.user && !state.user) stop(); });

const watch = (watcher: () => void) => {
  watchers.add(watcher);
  return () => { watchers.delete(watcher); };
};

/**
 * Calls `refetch` when one of the topics changes, after a reconnect, and every 30 seconds while disconnected.
 * Returns false once the connection has been down for a few seconds.
 */
export function useLive(topics: LiveTopic[], refetch: () => void): boolean {
  const latest = useRef(refetch);
  useEffect(() => { latest.current = refetch; });
  const wanted = topics.join();

  useEffect(() => {
    const listener = { topics: wanted.split(','), refetch: () => latest.current() };
    listeners.add(listener);
    connect();
    return () => {
      listeners.delete(listener);
      due.delete(listener);
    };
  }, [wanted]);

  return useSyncExternalStore(watch, () => live, () => true);
}
