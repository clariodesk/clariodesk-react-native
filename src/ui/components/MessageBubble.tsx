/**
 * One message bubble (parity with the Flutter `cd_message_bubble.dart`):
 * own/agent/system styling, delivery ticks via `readStateOf`, URL linkify,
 * failed→tap-to-retry calling `ClarioDesk.retryMessage`, and an attachment block.
 */
import * as React from 'react';
import { I18nManager, Linking, Pressable, Text, View } from 'react-native';

import {
  ClarioDesk,
  readStateOf,
  type Attachment,
  type Message,
  type MessageReadState,
  type Ticket,
} from '../../index';
import { useStrings, useTheme } from '../context';
import { clockTime } from '../time';
import { AttachmentTile } from './AttachmentTile';
import { Avatar } from './Avatar';

const URL_RE = /((https?:\/\/|www\.)[^\s]+)/gi;
const TRAILING = new Set(['.', ',', ';', ':', '!', '?', ')', ']', '}', '>']);

interface Segment {
  text: string;
  url?: string;
}

/** Split a body into plain + link segments (trailing punctuation stays plain). */
function linkify(body: string): Segment[] {
  const out: Segment[] = [];
  let last = 0;
  for (const m of body.matchAll(URL_RE)) {
    const start = m.index ?? 0;
    let raw = m[0];
    let trailing = '';
    while (raw.length > 0 && TRAILING.has(raw[raw.length - 1]!)) {
      trailing = raw[raw.length - 1]! + trailing;
      raw = raw.slice(0, -1);
    }
    if (start > last) out.push({ text: body.slice(last, start) });
    const href = raw.startsWith('www.') ? `https://${raw}` : raw;
    out.push({ text: raw, url: href });
    if (trailing) out.push({ text: trailing });
    last = start + m[0].length;
  }
  if (last < body.length) out.push({ text: body.slice(last) });
  return out.length > 0 ? out : [{ text: body }];
}

/**
 * Own-message delivery tick. Mirrors the Flutter `done_all`/`check`/`schedule`
 * Material glyphs: a TIGHT overlapping double-check for read (not two spaced
 * `✓✓`), a single check for sent, a monochrome clock for sending, and a
 * monochrome `!` for failed — no color emoji, so it reads as a status, not a
 * sticker.
 */
function StatusTick({
  failed,
  read,
  color,
}: {
  failed: boolean;
  read: MessageReadState;
  color: string;
}): React.ReactElement {
  if (failed) {
    return <Text style={{ marginLeft: 4, fontSize: 11, fontWeight: '700', color }}>!</Text>;
  }
  if (read === 'sending') {
    return <Text style={{ marginLeft: 4, fontSize: 10, color }}>◷</Text>;
  }
  if (read === 'read') {
    // Two checks overlapped into a single `done_all`-style glyph.
    return (
      <View style={{ flexDirection: 'row', alignItems: 'center', marginLeft: 4 }}>
        <Text style={{ fontSize: 11, color }}>✓</Text>
        <Text style={{ fontSize: 11, color, marginLeft: -5 }}>✓</Text>
      </View>
    );
  }
  return <Text style={{ marginLeft: 4, fontSize: 11, color }}>✓</Text>;
}

/**
 * Position of a message inside a same-author run — drives grouped corners,
 * intra-group spacing, and footer/avatar/author visibility (computed by
 * `MessageList`).
 */
export type GroupPosition = 'single' | 'first' | 'middle' | 'last';

export function MessageBubble({
  message,
  ticket,
  position = 'single',
  showsTick = true,
  onOpenAttachment,
}: {
  message: Message;
  ticket: Ticket | null;
  position?: GroupPosition;
  /**
   * Read receipts collapse to the conversation's newest own message
   * (iMessage-style) — older bubbles drop the tick so one accent badge
   * answers "how far has support read". Sending/failed still render
   * per-message wherever they occur.
   */
  showsTick?: boolean;
  onOpenAttachment: (media: Attachment[], initial: Attachment) => void;
}): React.ReactElement {
  const theme = useTheme();
  const strings = useStrings();
  const isFirst = position === 'single' || position === 'first';
  const isLast = position === 'single' || position === 'last';

  // System message — centered subtle line, no bubble.
  if (message.authorType === 'system') {
    return (
      <View style={{ paddingVertical: 8, paddingHorizontal: 24 }}>
        <Text
          accessibilityLabel={message.body}
          style={{
            color: theme.secondaryText,
            fontSize: 12,
            textAlign: 'center',
            fontFamily: theme.fontFamily,
          }}
        >
          {message.body}
        </Text>
      </View>
    );
  }

  const isMine = message.authorType === 'end_user';
  const bg = isMine ? theme.primary : theme.componentBackground;
  const fg = isMine ? theme.onColorFor(theme.primary, theme.onPrimary) : theme.primaryText;
  const hasBody = message.body.trim().length > 0;
  const attachments = message.attachments as readonly Attachment[];
  const hasAttachments = attachments.length > 0;
  const readState: MessageReadState = ticket == null ? 'sent' : readStateOf(message, ticket);
  const canRetry = message.failed;

  // Grouped corners: the edge facing the sender stays tight between runs of
  // the same author; the outer corners keep the full radius. RTL flips which
  // physical side is the "mine" edge.
  const full = hasBody ? Math.max(theme.cornerRadius, 16) + 2 : 4;
  const tight = 6;
  const mineEnd = isMine !== I18nManager.isRTL;
  const startTop = isMine ? full : isFirst ? full : tight;
  const startBottom = isMine ? full : isLast ? full : tight;
  const endTop = isMine ? (isFirst ? full : tight) : full;
  const endBottom = isMine ? (isLast ? full : tight) : full;
  const corners = {
    borderTopLeftRadius: mineEnd ? startTop : endTop,
    borderBottomLeftRadius: mineEnd ? startBottom : endBottom,
    borderTopRightRadius: mineEnd ? endTop : startTop,
    borderBottomRightRadius: mineEnd ? endBottom : startBottom,
  };

  // Media (image|video) vs files.
  const media = attachments.filter((a) => a.kind === 'image' || a.kind === 'video');
  const files = attachments.filter((a) => a.kind === 'file' || a.kind === 'unknown');
  const singleMedia = media.length === 1;
  const tapsEnabled = !canRetry;

  const a11y = buildA11y();

  const content = (
    <View style={{ alignItems: isMine ? 'flex-end' : 'flex-start' }}>
      {!isMine && isFirst ? (
        <Text
          style={{
            color: theme.secondaryText,
            fontSize: 11.5,
            fontWeight: '600',
            marginBottom: 4,
            paddingHorizontal: 4,
            fontFamily: theme.fontFamily,
          }}
        >
          {message.authorName ?? strings.supportName}
        </Text>
      ) : null}
      {hasAttachments ? (
        <View style={{ marginBottom: hasBody ? 4 : 0, alignItems: isMine ? 'flex-end' : 'flex-start' }}>
          {media.length > 0 ? (
            <View
              style={{
                flexDirection: 'row',
                flexWrap: 'wrap',
                justifyContent: isMine ? 'flex-end' : 'flex-start',
                gap: 4,
              }}
            >
              {media.map((a) => (
                <AttachmentTile
                  key={a.id}
                  attachment={a}
                  single={singleMedia}
                  isMine={isMine}
                  enableTaps={tapsEnabled}
                  onOpen={(att) => onOpenAttachment(media, att)}
                />
              ))}
            </View>
          ) : null}
          {files.map((a) => (
            <View key={a.id} style={{ marginTop: 4 }}>
              <AttachmentTile attachment={a} single={false} isMine={isMine} enableTaps={tapsEnabled} />
            </View>
          ))}
        </View>
      ) : null}

      {hasBody ? (
        <View
          style={{
            maxWidth: '78%',
            backgroundColor: bg,
            paddingHorizontal: 14,
            paddingVertical: 9,
            overflow: 'hidden',
            opacity: readState === 'sending' ? 0.75 : 1,
            ...corners,
          }}
        >
          <Text style={{ color: fg, fontSize: 15, lineHeight: 15 * 1.35, fontFamily: theme.fontFamily }}>
            {linkify(message.body).map((seg, i) =>
              seg.url != null ? (
                <Text
                  key={i}
                  onPress={() => Linking.openURL(seg.url!).catch(() => {})}
                  style={{ textDecorationLine: 'underline', color: fg }}
                >
                  {seg.text}
                </Text>
              ) : (
                <Text key={i}>{seg.text}</Text>
              )
            )}
          </Text>
        </View>
      ) : null}

      {/* Meta row — once per group (or always on a failed send). */}
      {isLast || message.failed ? (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            marginTop: 3,
            paddingHorizontal: 4,
          }}
        >
          {message.failed ? (
            <Text style={{ color: theme.error, fontSize: 10, fontFamily: theme.fontFamily }}>
              {strings.sendFailedRetry}
            </Text>
          ) : (
            <Text style={{ color: theme.secondaryText, fontSize: 10, fontFamily: theme.fontFamily }}>
              {clockTime(message.createdAt)}
            </Text>
          )}
          {isMine && (showsTick || message.failed || readState === 'sending') ? (
            <StatusTick
              failed={message.failed}
              read={readState}
              color={
                message.failed
                  ? theme.error
                  : readState === 'read'
                    ? theme.primary
                    : theme.secondaryText
              }
            />
          ) : null}
        </View>
      ) : null}
    </View>
  );

  // Agent messages get an avatar gutter; the avatar itself anchors the
  // group's last bubble (parity with the Swift thread).
  const withGutter = isMine ? (
    content
  ) : (
    <View style={{ flexDirection: 'row', alignItems: 'flex-end', alignSelf: 'stretch' }}>
      <View style={{ width: 26, marginRight: 8 }}>
        {isLast ? <Avatar size={26} name={message.authorName} /> : null}
      </View>
      <View style={{ flex: 1, alignItems: 'flex-start' }}>{content}</View>
    </View>
  );

  return (
    <View
      accessible
      accessibilityRole={canRetry ? 'button' : undefined}
      accessibilityLabel={a11y}
      style={{
        paddingTop: isFirst ? 10 : 2,
        paddingBottom: 2,
        paddingHorizontal: 12,
        alignItems: isMine ? 'flex-end' : 'flex-start',
      }}
    >
      {canRetry ? (
        <Pressable onPress={() => ClarioDesk.retryMessage(message).catch(() => {})}>
          {withGutter}
        </Pressable>
      ) : (
        withGutter
      )}
    </View>
  );

  function buildA11y(): string {
    const who = isMine ? 'You said' : `${strings.supportName} said`;
    const parts: string[] = [hasBody ? `${who}: ${message.body}` : who];
    if (hasAttachments) {
      parts.push(`${attachments.length} attachment${attachments.length === 1 ? '' : 's'}`);
    }
    parts.push(clockTime(message.createdAt));
    if (message.failed) parts.push('failed to send, tap to retry');
    else if (isMine) {
      if (readState === 'sending') parts.push('sending');
      else if (readState === 'read') parts.push(strings.readReceiptLabel);
      else parts.push('sent');
    }
    return parts.join(', ');
  }
}
