/**
 * Inverted message list with day-divider chips, same-author message grouping
 * (≤5-minute gaps, same day — parity with the Swift thread), and a pinned
 * typing row. Default `FlatList` (zero native dep). Builds a flat row model
 * from the chronological messages, then feeds the inverted list.
 */
import * as React from 'react';
import { useMemo } from 'react';
import { FlatList, Text, View } from 'react-native';

import type { Attachment, Message, Ticket } from '../../index';
import { useTheme } from '../context';
import { dayLabel, sameLocalDay } from '../time';
import { Avatar } from './Avatar';
import { MessageBubble, type GroupPosition } from './MessageBubble';
import { TypingIndicator } from './TypingIndicator';

type Row =
  | { kind: 'message'; message: Message; position: GroupPosition; showsTick: boolean }
  | { kind: 'divider'; when: Date; key: string }
  | { kind: 'typing' };

const GROUP_GAP_MS = 5 * 60 * 1000;

/** Same-author run test: system messages never chain. */
function chains(a: Message, b: Message): boolean {
  return (
    a.authorType === b.authorType &&
    a.authorType !== 'system' &&
    b.createdAt.getTime() - a.createdAt.getTime() < GROUP_GAP_MS &&
    sameLocalDay(a.createdAt, b.createdAt)
  );
}

export function MessageList({
  messages,
  ticket,
  typing,
  onOpenAttachment,
}: {
  messages: Message[];
  ticket: Ticket | null;
  typing: boolean;
  onOpenAttachment: (media: Attachment[], initial: Attachment) => void;
}): React.ReactElement {
  const theme = useTheme();

  // Build chronological rows (divider before the first message of each day,
  // group position per same-author run), then reverse for the inverted list.
  // The typing row is prepended so it sits at the visual bottom (index 0).
  const data = useMemo<Row[]>(() => {
    const rows: Row[] = [];
    let newestOwnId: string | null = null;
    for (const m of messages) {
      if (m.authorType === 'end_user') newestOwnId = m.id;
    }
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i]!;
      const prev = i > 0 ? messages[i - 1]! : null;
      const next = i < messages.length - 1 ? messages[i + 1]! : null;
      const newDay = prev == null || !sameLocalDay(prev.createdAt, m.createdAt);
      if (newDay) {
        rows.push({ kind: 'divider', when: m.createdAt, key: `div-${m.id}` });
      }
      const joinsPrev = prev != null && !newDay && chains(prev, m);
      const joinsNext = next != null && chains(m, next);
      const position: GroupPosition = joinsPrev
        ? joinsNext
          ? 'middle'
          : 'last'
        : joinsNext
          ? 'first'
          : 'single';
      rows.push({ kind: 'message', message: m, position, showsTick: m.id === newestOwnId });
    }
    const reversed = rows.reverse();
    return typing ? [{ kind: 'typing' }, ...reversed] : reversed;
  }, [messages, typing]);

  const keyExtractor = (row: Row, index: number): string => {
    if (row.kind === 'message') return `m-${row.message.id}`;
    if (row.kind === 'divider') return row.key;
    return `typing-${index}`;
  };

  const renderItem = ({ item }: { item: Row }): React.ReactElement => {
    if (item.kind === 'typing') {
      return (
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', paddingHorizontal: 12, paddingTop: 10 }}>
          <View style={{ marginRight: 8, marginBottom: 4 }}>
            <Avatar size={26} />
          </View>
          <TypingIndicator />
        </View>
      );
    }
    if (item.kind === 'divider') {
      return (
        <View style={{ paddingVertical: 10, alignItems: 'center' }}>
          <View
            style={{
              paddingHorizontal: 10,
              paddingVertical: 4,
              borderRadius: 999,
              backgroundColor: theme.componentBackground,
            }}
          >
            <Text
              style={{
                color: theme.secondaryText,
                fontSize: 11,
                fontWeight: '600',
                fontFamily: theme.fontFamily,
              }}
            >
              {dayLabel(item.when)}
            </Text>
          </View>
        </View>
      );
    }
    return (
      <MessageBubble
        message={item.message}
        ticket={ticket}
        position={item.position}
        showsTick={item.showsTick}
        onOpenAttachment={onOpenAttachment}
      />
    );
  };

  return (
    <FlatList
      inverted
      data={data}
      keyExtractor={keyExtractor}
      renderItem={renderItem}
      contentContainerStyle={{ paddingVertical: 8 }}
      keyboardShouldPersistTaps="handled"
    />
  );
}
