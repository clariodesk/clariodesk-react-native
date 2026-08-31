/**
 * Self-contained modal screen stack for the pre-built UI. No host navigation
 * library — the UI presents its own screens inside one RN-core `<Modal>` with a
 * small in-memory stack (push / pop / replace / dismiss), driven by a reducer.
 *
 * An imperative controller (a module-level event bus the provider registers
 * against) lets `openInbox()` / `openTicket(id)` etc. fire from anywhere — even
 * outside React — exactly like the Flutter `ClarioDeskWidgets.openInbox(context)`
 * static entry points.
 */
import { useEffect, useReducer } from 'react';

import type { OutgoingAttachment } from '../core/models';
import { ClarioDesk } from '../index';
import { tryCaptureScreen } from './capture';

/** A route on the modal stack. */
export type Route =
  | { name: 'inbox' }
  | { name: 'thread'; ticketId: string }
  | { name: 'new' }
  | { name: 'bug'; screenshot?: OutgoingAttachment }
  | { name: 'board' }
  | { name: 'boardPost'; postId: string };

interface NavState {
  /** Whether the modal is presented. */
  visible: boolean;
  /** The screen stack; the last entry is the visible screen. */
  stack: Route[];
}

type NavAction =
  | { type: 'present'; route: Route }
  | { type: 'push'; route: Route }
  | { type: 'replace'; route: Route }
  | { type: 'pop' }
  | { type: 'dismiss' };

export const initialNavState: NavState = { visible: false, stack: [] };

export function navReducer(state: NavState, action: NavAction): NavState {
  switch (action.type) {
    case 'present':
      // Open fresh at `route` (resets any prior stack).
      return { visible: true, stack: [action.route] };
    case 'push':
      return { ...state, stack: [...state.stack, action.route] };
    case 'replace': {
      if (state.stack.length === 0) {
        return { ...state, stack: [action.route] };
      }
      const next = state.stack.slice(0, -1);
      next.push(action.route);
      return { ...state, stack: next };
    }
    case 'pop': {
      if (state.stack.length <= 1) {
        // Popping the root dismisses the modal.
        return { visible: false, stack: [] };
      }
      return { ...state, stack: state.stack.slice(0, -1) };
    }
    case 'dismiss':
      return { visible: false, stack: [] };
    default:
      return state;
  }
}

// — Imperative controller (module-level bus) ————————————————————————————

type Dispatch = (action: NavAction) => void;

let registered: Dispatch | null = null;

/** Called by the provider to wire its dispatcher into the module-level API. */
export function registerNav(dispatch: Dispatch | null): void {
  registered = dispatch;
}

function send(action: NavAction): void {
  if (registered == null) {
    if (__DEV__) {
      // eslint-disable-next-line no-console
      console.warn(
        '[ClarioDesk] UI navigation called before <ClarioDeskProvider> mounted.'
      );
    }
    return;
  }
  registered(action);
}

/** Open the conversation list (full pre-built UI). */
export function openInbox(): void {
  send({ type: 'present', route: { name: 'inbox' } });
}

/** Open straight to a single conversation thread. */
export function openTicket(ticketId: string): void {
  send({ type: 'present', route: { name: 'thread', ticketId } });
}

/** Resolve a notification's opaque delivery handle, then open the authorized
 * prebuilt destination. Returns false for a foreign/stale-device payload. */
export async function openFromPush(data: Record<string, unknown>): Promise<boolean> {
  const target = await ClarioDesk.resolvePushTarget(data);
  if (target == null) return false;
  if (target.kind === 'ticket') openTicket(target.ticketId);
  else openInbox();
  return true;
}

/** Open straight to the new-conversation composer. */
export function openNewConversation(): void {
  send({ type: 'present', route: { name: 'new' } });
}

/**
 * Open the bug-report form. Captures a screenshot of the current screen FIRST
 * (before the SDK's own modal is presented, so it's never in frame — §D2), then
 * presents. Capture is best-effort: no `react-native-view-shot` peer, or a
 * capture failure, just presents the form with no preview tile.
 */
export function openBugReport(): void {
  void tryCaptureScreen().then(
    (screenshot) =>
      send({
        type: 'present',
        route: { name: 'bug', screenshot: screenshot ?? undefined },
      }),
    () => send({ type: 'present', route: { name: 'bug' } })
  );
}

/** Open the in-app feedback board (browse, vote, post, comment). */
export function openBoard(): void {
  send({ type: 'present', route: { name: 'board' } });
}

/** Dismiss the pre-built UI modal entirely. */
export function dismiss(): void {
  send({ type: 'dismiss' });
}

/** Provider-internal hook: owns the reducer state and registers/clears the bus. */
export function useNavController(): {
  state: NavState;
  dispatch: Dispatch;
} {
  const [state, dispatch] = useReducer(navReducer, initialNavState);
  useEffect(() => {
    registerNav(dispatch);
    return () => registerNav(null);
  }, []);
  return { state, dispatch };
}
