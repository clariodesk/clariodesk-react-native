/**
 * Inbox / conversation list (parity with the Flutter `conversation_list_screen`).
 * App bar + ＋ (new conversation), a connection banner, an Active vs collapsible
 * Resolved split, and a chat-style conversation row. Loading skeleton, empty
 * state → inline composer, error → tap-to-retry.
 */
import * as React from 'react';
import { useEffect, useMemo, useState } from 'react';
import { Animated, FlatList, Pressable, Text, View } from 'react-native';

import { ClarioDesk, type Ticket } from '../../index';
import { useAgentPresence, useTickets } from '../../hooks';
import { Avatar } from '../components/Avatar';
import { AppBar } from '../components/AppBar';
import { ConnectionBanner } from '../components/ConnectionBanner';
import { EmptyState } from '../components/EmptyState';
import { useUi } from '../context';
import { relativeShort } from '../time';
import { NewConversationBody } from './NewConversationScreen';

function isActive(t: Ticket): boolean {
  return t.status === 'open' || t.status === 'pending' || t.status === 'unknown';
}

function byRecent(a: Ticket, b: Ticket): number {
  return b.lastMessageAt.getTime() - a.lastMessageAt.getTime();
}

export function InboxScreen(): React.ReactElement {
  const { theme, strings, push } = useUi();
  const { tickets, loading } = useTickets();
  const [errored, setErrored] = useState(false);

  const empty = !loading && tickets.length === 0;

  return (
    <View style={{ flex: 1, backgroundColor: theme.background }}>
      <AppBar
        title={empty ? strings.newConversationCta : strings.inboxTitle}
        action={
          empty ? null : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={strings.newConversationCta}
              onPress={() => push({ name: 'new' })}
              style={({ pressed }) => ({
                width: 32,
                height: 32,
                borderRadius: 16,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: theme.primary,
                opacity: pressed ? 0.8 : 1,
                overflow: 'hidden',
              })}
            >
              <Text
                style={{
                  fontSize: 17,
                  lineHeight: 20,
                  fontWeight: '600',
                  color: theme.onColorFor(theme.primary, theme.onPrimary),
                }}
              >
                ＋
              </Text>
            </Pressable>
          )
        }
      />
      <ConnectionBanner />
      <View style={{ flex: 1 }}>
        {loading ? (
          <InboxSkeleton />
        ) : errored ? (
          <EmptyState
            message={strings.loadError}
            onPress={() => {
              setErrored(false);
              ClarioDesk.fetchTickets().catch(() => setErrored(true));
            }}
          />
        ) : empty ? (
          <NewConversationBody onCreated={(id) => push({ name: 'thread', ticketId: id })} />
        ) : (
          <ConversationList tickets={tickets} />
        )}
      </View>
    </View>
  );
}

function InboxSkeleton(): React.ReactElement {
  const { theme } = useUi();
  // Gentle opacity pulse — the zero-dep stand-in for a shimmer sweep.
  const pulse = useMemo(() => new Animated.Value(1), []);
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 0.45, duration: 700, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 1, duration: 700, useNativeDriver: true }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);

  const bar = (width: number): React.ReactElement => (
    <View style={{ width, height: 11, borderRadius: 6, backgroundColor: theme.componentBackground }} />
  );
  return (
    <Animated.View style={{ opacity: pulse }}>
      {Array.from({ length: 6 }).map((_, i) => (
        <View key={i} style={{ flexDirection: 'row', paddingHorizontal: 16, paddingVertical: 12 }}>
          <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: theme.componentBackground }} />
          <View style={{ marginLeft: 12, justifyContent: 'center' }}>
            {bar(130)}
            <View style={{ height: 8 }} />
            {bar(220)}
          </View>
        </View>
      ))}
    </Animated.View>
  );
}

// — Section split + rows ————————————————————————————————————————————————

type ListRow =
  | { kind: 'header'; label: string; count?: number; expanded?: boolean; onToggle?: () => void; key: string }
  | { kind: 'row'; ticket: Ticket; muted: boolean };

function ConversationList({ tickets }: { tickets: Ticket[] }): React.ReactElement {
  const { strings } = useUi();
  const [resolvedExpanded, setResolvedExpanded] = useState<boolean | null>(null);

  const active: Ticket[] = [];
  const resolved: Ticket[] = [];
  for (const t of tickets) (isActive(t) ? active : resolved).push(t);
  active.sort(byRecent);
  resolved.sort(byRecent);

  const expanded = resolvedExpanded ?? active.length === 0;

  const rows: ListRow[] = [];
  if (active.length > 0) {
    rows.push({ kind: 'header', label: strings.activeBadge, key: 'h-active' });
    for (const t of active) rows.push({ kind: 'row', ticket: t, muted: false });
  }
  if (resolved.length > 0) {
    rows.push({
      kind: 'header',
      label: strings.resolvedBadge,
      count: resolved.length,
      expanded,
      onToggle: () => setResolvedExpanded(!expanded),
      key: 'h-resolved',
    });
    if (expanded) for (const t of resolved) rows.push({ kind: 'row', ticket: t, muted: true });
  }

  return (
    <FlatList
      data={rows}
      keyExtractor={(r) => (r.kind === 'header' ? r.key : `t-${r.ticket.id}`)}
      contentContainerStyle={{ paddingBottom: 12 }}
      renderItem={({ item }) =>
        item.kind === 'header' ? (
          <SectionHeader label={item.label} count={item.count} expanded={item.expanded} onToggle={item.onToggle} />
        ) : (
          <ConversationRow ticket={item.ticket} muted={item.muted} />
        )
      }
    />
  );
}

function SectionHeader({
  label,
  count,
  expanded,
  onToggle,
}: {
  label: string;
  count?: number;
  expanded?: boolean;
  onToggle?: () => void;
}): React.ReactElement {
  const { theme } = useUi();
  const labelStyle = {
    color: theme.secondaryText,
    fontSize: 11,
    fontWeight: '600' as const,
    letterSpacing: 0.6,
    fontFamily: theme.fontFamily,
  };
  const inner = (
    <View style={{ flexDirection: 'row', alignItems: 'center', paddingTop: 16, paddingBottom: 7, paddingLeft: 18, paddingRight: 16 }}>
      <Text style={labelStyle}>{label.toUpperCase()}</Text>
      {count != null ? <Text style={[labelStyle, { fontWeight: '400', marginLeft: 6 }]}>{count}</Text> : null}
      <View style={{ flex: 1 }} />
      {onToggle != null ? (
        <Text style={{ color: theme.secondaryText, fontSize: 16 }}>{expanded ? '⌄' : '›'}</Text>
      ) : null}
    </View>
  );
  if (onToggle == null) return inner;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      accessibilityLabel={`${label}, ${count ?? 0}`}
      onPress={onToggle}
    >
      {inner}
    </Pressable>
  );
}

function ConversationRow({ ticket, muted }: { ticket: Ticket; muted: boolean }): React.ReactElement {
  const { theme, strings, push } = useUi();
  const agentsOnline = useAgentPresence();
  const isBug = ticket.type === 'bug';
  const unread = !muted && ticket.hasUnreadReply;
  const author = ticket.lastMessageAuthor;
  const fromSupport = author === 'agent' || author === 'system' || author === 'ai';
  const rawPreview = (ticket.lastMessagePreview ?? '').trim();

  let previewLine: string;
  if (rawPreview === '') previewLine = muted ? ticket.subject : strings.awaitingReply;
  else if (fromSupport) previewLine = rawPreview;
  else previewLine = strings.youPrefix + rawPreview;

  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => push({ name: 'thread', ticketId: ticket.id })}
      style={({ pressed }) => ({
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 16,
        paddingVertical: 11,
        backgroundColor: pressed ? theme.componentBackground : 'transparent',
      })}
    >
      <Avatar size={44} isBug={isBug} online={agentsOnline && !muted} muted={muted} />
      <View style={{ flex: 1, marginLeft: 12 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Text
            numberOfLines={1}
            style={{
              flex: 1,
              color: muted ? theme.secondaryText : theme.primaryText,
              fontSize: 15,
              fontWeight: unread ? '700' : '500',
              fontFamily: theme.fontFamily,
            }}
          >
            {ticket.subject}
          </Text>
          <Text
            style={{
              marginLeft: 8,
              color: unread ? theme.primary : theme.secondaryText,
              fontSize: 11,
              fontWeight: unread ? '600' : '400',
              fontFamily: theme.fontFamily,
            }}
          >
            {relativeShort(ticket.lastMessageAt)}
          </Text>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 4 }}>
          {muted ? (
            <Text style={{ color: theme.secondaryText, fontSize: 11, marginRight: 5, opacity: 0.8 }}>✓</Text>
          ) : null}
          <Text
            numberOfLines={1}
            style={{
              flex: 1,
              color: unread ? theme.primaryText : theme.secondaryText,
              fontSize: 12.5,
              fontWeight: unread ? '600' : '400',
              fontFamily: theme.fontFamily,
            }}
          >
            {previewLine}
          </Text>
          {unread ? (
            <View
              style={{
                marginLeft: 8,
                paddingHorizontal: 8,
                paddingVertical: 2.5,
                borderRadius: 999,
                backgroundColor: theme.primary,
                overflow: 'hidden',
              }}
            >
              <Text
                style={{
                  fontSize: 10.5,
                  fontWeight: '600',
                  color: theme.onColorFor(theme.primary, theme.onPrimary),
                  fontFamily: theme.fontFamily,
                }}
              >
                {strings.yourTurn}
              </Text>
            </View>
          ) : null}
        </View>
      </View>
    </Pressable>
  );
}
