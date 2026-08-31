/**
 * Optional React-binding entry point: `@clariodesk/react-native/hooks`.
 *
 * These are NOT pre-built UI — they're the idiomatic way to consume the SDK's
 * live data inside a component. They wrap the framework-agnostic `subscribe*`
 * methods from the core facade. Importing this module pulls in `react`; the
 * core SDK (`@clariodesk/react-native`) has no React dependency.
 */
import { useEffect, useRef, useState } from 'react';

import {
  ClarioDesk,
  type ClarioDeskConnectionState,
  type ClarioDeskState,
  type ConversationSyncState,
  type Message,
  type SupportSurface,
  type Ticket,
} from '../index';

export interface UseTicketsResult {
  tickets: Ticket[];
  /** True until the first emission (initial prime) lands. */
  loading: boolean;
}

export interface UseMessagesResult {
  messages: Message[];
  loading: boolean;
}

/** Live inbox. Re-renders on every ticket/message/status change. */
export function useTickets(): UseTicketsResult {
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const off = ClarioDesk.subscribeTickets((next) => {
      setTickets(next);
      setLoading(false);
    });
    return off;
  }, []);

  return { tickets, loading };
}

/** Live message thread for one ticket. Re-subscribes when `ticketId` changes. */
export function useMessages(ticketId: string): UseMessagesResult {
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    setMessages([]);
    const off = ClarioDesk.subscribeMessages(ticketId, (next) => {
      setMessages(next);
      setLoading(false);
    });
    return off;
  }, [ticketId]);

  return { messages, loading };
}

/**
 * Reactive view of the SDK's init/identify state. Re-renders when `init`,
 * `identify`, or `reset` change the lifecycle — unlike a one-shot getter read.
 */
export function useClarioDesk(): ClarioDeskState {
  const [state, setState] = useState<ClarioDeskState>(() => ({
    isInitialized: ClarioDesk.isInitialized,
    isIdentified: ClarioDesk.isIdentified,
  }));
  useEffect(() => ClarioDesk.subscribeState(setState), []);
  return state;
}

/**
 * Live app-wide realtime connection health. Defaults to `disconnected` until
 * the first emission. (Producer lands with the realtime transport seam.)
 */
export function useConnection(): ClarioDeskConnectionState {
  const [state, setState] = useState<ClarioDeskConnectionState>('disconnected');
  useEffect(() => ClarioDesk.subscribeConnection(setState), []);
  return state;
}

/** Whether at least one support agent is currently online. */
export function useAgentPresence(): boolean {
  const [online, setOnline] = useState(false);
  useEffect(() => ClarioDesk.subscribeAgentPresence(setOnline), []);
  return online;
}

/** Whether support is currently typing in `ticketId`. */
export function useTyping(ticketId: string): boolean {
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    setTyping(false);
    return ClarioDesk.subscribeTyping(ticketId, setTyping);
  }, [ticketId]);
  return typing;
}

/** Per-conversation sync lifecycle for `ticketId`. Defaults to `loading`. */
export function useSync(ticketId: string): ConversationSyncState {
  const [state, setState] = useState<ConversationSyncState>('loading');
  useEffect(() => {
    setState('loading');
    return ClarioDesk.subscribeSync(ticketId, setState);
  }, [ticketId]);
  return state;
}

/**
 * Reserved non-replay navigation hook. Identity-v3 generic pushes contain no
 * ticket id and therefore emit nothing here; custom UI handles a non-null
 * `openTicketFromPush` result by opening its support inbox.
 */
export function usePushOpened(handler: (ticketId: string) => void): void {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => ClarioDesk.subscribePushOpened((id) => ref.current(id)), []);
}

/** Keep a custom support route's attention lease aligned with navigation
 * focus. Pass `useIsFocused()` (or equivalent) as `focused`. */
export function useVisibleSupportSurface(
  surface: SupportSurface | null,
  focused = true,
): void {
  const kind = surface?.kind ?? null;
  const ticketId = surface?.kind === 'ticket' ? surface.ticketId : null;
  useEffect(() => {
    if (!focused || kind == null) {
      void ClarioDesk.clearVisibleSupportSurface();
      return;
    }
    void ClarioDesk.setVisibleSupportSurface(
      kind === 'ticket' && ticketId != null ? { kind, ticketId } : { kind: 'inbox' },
    );
    return () => {
      void ClarioDesk.clearVisibleSupportSurface();
    };
  }, [focused, kind, ticketId]);
}
