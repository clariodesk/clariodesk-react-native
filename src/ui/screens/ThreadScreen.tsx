/**
 * Conversation thread (parity with the Flutter `conversation_detail_screen`):
 * an inverted message list with day dividers, an incoming typing indicator, an
 * "Active now" subtitle when an agent is present, debounced `markRead`, an
 * inline CSAT prompt + reply-to-reopen bar on settled threads, and the composer
 * with a throttled outgoing typing relay.
 */
import * as React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  Text,
  View,
} from 'react-native';

import {
  ClarioDesk,
  type Attachment,
  type OutgoingAttachment,
} from '../../index';
import {
  useAgentPresence,
  useMessages,
  useSync,
  useTickets,
  useTyping,
} from '../../hooks';
import { AppBar } from '../components/AppBar';
import { Avatar, withAlpha } from '../components/Avatar';
import { ConnectionBanner, SyncHint } from '../components/ConnectionBanner';
import { Composer } from '../components/Composer';
import { CsatPrompt } from '../components/CsatPrompt';
import { MessageList } from '../components/MessageList';
import { useUi } from '../context';
import { usePicker } from '../picker-context';
import { useBottomInset } from '../safe-area';
import { ImageViewer, type ViewerState } from './ImageViewerScreen';

const TYPING_THROTTLE_MS = 3_000;
const TYPING_IDLE_MS = 4_000;
const MARK_READ_DEBOUNCE_MS = 400;

export function ThreadScreen({ ticketId }: { ticketId: string }): React.ReactElement {
  const { theme, strings } = useUi();
  const picker = usePicker();
  const { messages, loading } = useMessages(ticketId);
  const sync = useSync(ticketId);
  const typing = useTyping(ticketId);
  const agentOnline = useAgentPresence();
  const { tickets } = useTickets();

  const ticket = useMemo(() => tickets.find((t) => t.id === ticketId) ?? null, [tickets, ticketId]);

  const [replying, setReplying] = useState(false);
  const [viewer, setViewer] = useState<ViewerState | null>(null);

  // Re-collapse the composer when the thread freshly transitions to resolved.
  const prevStatus = useRef(ticket?.status);
  useEffect(() => {
    const status = ticket?.status;
    if (
      (status === 'resolved' || status === 'closed') &&
      status !== prevStatus.current
    ) {
      setReplying(false);
    }
    prevStatus.current = status;
  }, [ticket?.status]);

  // — markRead (debounced 400ms) on first data + each fresh incoming reply ——
  const markReadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastIncomingId = useRef<string | null>(null);
  const hadData = useRef(false);
  useEffect(() => {
    if (messages.length === 0) return;
    // newest agent/ai message (system + own excluded — parity with Flutter).
    let newest: (typeof messages)[number] | null = null;
    for (const m of messages) {
      if (m.authorType === 'agent' || m.authorType === 'ai') newest = m;
    }
    const firstData = !hadData.current;
    const newIncoming = newest != null && newest.id !== lastIncomingId.current;
    if (hadData.current && newIncoming && newest != null) {
      AccessibilityInfo.announceForAccessibility(`${strings.supportName}: ${newest.body}`);
    }
    if (newest != null) lastIncomingId.current = newest.id;
    if (firstData || newIncoming) {
      if (markReadTimer.current != null) clearTimeout(markReadTimer.current);
      markReadTimer.current = setTimeout(() => {
        ClarioDesk.markRead(ticketId).catch(() => {});
      }, MARK_READ_DEBOUNCE_MS);
    }
    hadData.current = true;
  }, [messages, ticketId, strings.supportName]);

  useEffect(() => {
    return () => {
      if (markReadTimer.current != null) clearTimeout(markReadTimer.current);
    };
  }, []);

  // — Outgoing typing relay (throttle ≤1/3s, idle 4s, stop on send/blur/leave) —
  const outTyping = useRef({ active: false, lastTrue: 0 });
  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stopOutTyping = (): void => {
    if (idleTimer.current != null) {
      clearTimeout(idleTimer.current);
      idleTimer.current = null;
    }
    outTyping.current.lastTrue = 0;
    if (outTyping.current.active) {
      outTyping.current.active = false;
      ClarioDesk.setTyping(ticketId, false).catch(() => {});
    }
  };

  const onComposerTyping = (): void => {
    const now = Date.now();
    if (now - outTyping.current.lastTrue > TYPING_THROTTLE_MS) {
      outTyping.current.lastTrue = now;
      outTyping.current.active = true;
      ClarioDesk.setTyping(ticketId, true).catch(() => {});
    }
    if (idleTimer.current != null) clearTimeout(idleTimer.current);
    idleTimer.current = setTimeout(stopOutTyping, TYPING_IDLE_MS);
  };

  // Stop the relay when leaving the thread.
  useEffect(() => {
    return () => {
      if (idleTimer.current != null) clearTimeout(idleTimer.current);
      if (outTyping.current.active) ClarioDesk.setTyping(ticketId, false).catch(() => {});
    };
  }, [ticketId]);

  const send = (body: string, attachments: OutgoingAttachment[]): void => {
    ClarioDesk.sendMessage(ticketId, body, attachments.length > 0 ? { attachments } : undefined).catch(() => {});
    stopOutTyping();
  };

  const isResolved = ticket?.status === 'resolved' || ticket?.status === 'closed';
  const showCsatBlock =
    isResolved && !replying && ClarioDesk.isFeatureEnabled('csat');

  const onOpenAttachment = (media: Attachment[], initial: Attachment): void => {
    const idx = Math.max(0, media.findIndex((a) => a.id === initial.id));
    setViewer({ media, index: idx });
  };

  // A failed initial load (nothing cached) surfaces as sync `error` — show
  // tap-to-retry rather than an infinite spinner (the `loading` flag from
  // `useMessages` only clears on an emission, which never arrives on failure).
  // Parity with the Flutter detail screen's `_loadFailed` branch.
  const loadFailed = sync === 'error';

  let body: React.ReactNode;
  if (messages.length > 0) {
    body = (
      <MessageList messages={messages} ticket={ticket} typing={typing} onOpenAttachment={onOpenAttachment} />
    );
  } else if (loading && !loadFailed) {
    body = (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator size="small" color={theme.primary} />
      </View>
    );
  } else {
    body = (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <Pressable
          accessibilityRole="button"
          onPress={() => ClarioDesk.fetchTicket(ticketId).catch(() => {})}
          style={{ padding: 24 }}
        >
          <Text style={{ color: theme.secondaryText, fontSize: 14, textAlign: 'center', fontFamily: theme.fontFamily }}>
            {strings.loadError}
          </Text>
        </Pressable>
      </View>
    );
  }

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={{ flex: 1, backgroundColor: theme.background }}
    >
      <AppBar
        titleNode={
          <View style={{ flexDirection: 'row', alignItems: 'center' }}>
            <Avatar size={32} online={agentOnline} />
            <View style={{ marginLeft: 10 }}>
              <Text style={{ color: theme.appBarForeground, fontSize: 15, fontWeight: '700', fontFamily: theme.fontFamily }}>
                {strings.supportName}
              </Text>
              {agentOnline ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 1 }}>
                  <View
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: 3,
                      backgroundColor: '#34C759',
                      marginRight: 4,
                    }}
                  />
                  <Text style={{ color: theme.secondaryText, fontSize: 11, fontFamily: theme.fontFamily }}>
                    {strings.activeNow}
                  </Text>
                </View>
              ) : null}
            </View>
          </View>
        }
      />
      <ConnectionBanner />
      <SyncHint ticketId={ticketId} />

      <View style={{ flex: 1 }}>{body}</View>

      {showCsatBlock && ticket != null ? (
        <>
          {/* Always shown on a settled thread — CsatPrompt self-collapses to a
              read-only "You rated this conversation" form once rated (parity
              with the Flutter `_CsatPrompt`). */}
          <CsatPrompt ticket={ticket} />
          <ReopenBar onReply={() => setReplying(true)} />
        </>
      ) : (
        <Composer
          picker={picker}
          autofocus={replying}
          onSend={send}
          onTyping={onComposerTyping}
          onStopTyping={stopOutTyping}
        />
      )}

      <ImageViewer state={viewer} onClose={() => setViewer(null)} />
    </KeyboardAvoidingView>
  );
}

function ReopenBar({ onReply }: { onReply: () => void }): React.ReactElement {
  const { theme, strings } = useUi();
  const bottomInset = useBottomInset();
  return (
    <View
      style={{
        paddingHorizontal: 12,
        paddingTop: 10,
        paddingBottom: 10 + bottomInset,
        backgroundColor: theme.appBarBackground,
        borderTopWidth: theme.borderWidth,
        borderTopColor: theme.componentBorder,
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={strings.reopenButton}
        onPress={onReply}
        style={({ pressed }) => ({
          paddingVertical: 13,
          borderRadius: 999,
          backgroundColor: withAlpha(theme.primary, pressed ? 0.18 : 0.1),
          borderWidth: theme.borderWidth,
          borderColor: withAlpha(theme.primary, 0.25),
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
        })}
      >
        <Text style={{ color: theme.primary, fontSize: 16, marginRight: 8 }}>↩</Text>
        <Text numberOfLines={1} style={{ color: theme.primary, fontSize: 15, fontWeight: '600', fontFamily: theme.fontFamily }}>
          {strings.reopenButton}
        </Text>
      </Pressable>
    </View>
  );
}
