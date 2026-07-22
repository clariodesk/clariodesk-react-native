/**
 * Inline CSAT prompt shown above the composer on a resolved/closed thread
 * (parity with the Flutter `_CsatPrompt`): a 5-face scale 😔😕😐🙂😄 + an
 * optional comment, calling `ClarioDesk.submitCsat`. Read-only once rated in a
 * prior session (a rating loaded from the server).
 */
import * as React from 'react';
import { useRef, useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';

import { ClarioDesk, hasCsat, type Ticket } from '../../index';
import { useUi } from '../context';

const FACES = ['😔', '😕', '😐', '🙂', '😄'];

export function CsatPrompt({ ticket }: { ticket: Ticket }): React.ReactElement {
  const { theme, strings } = useUi();
  const [localScore, setLocalScore] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [commentExpanded, setCommentExpanded] = useState(false);
  const [comment, setComment] = useState('');
  const commentTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const ratedThisSession = localScore != null;
  const rated = ratedThisSession || hasCsat(ticket);
  const shownScore = localScore ?? ticket.csatScore ?? 3;
  const readOnly = hasCsat(ticket) && !ratedThisSession;
  const canComment = !readOnly;

  const faceLabel = (score: number): string =>
    [
      strings.csatScore1Label,
      strings.csatScore2Label,
      strings.csatScore3Label,
      strings.csatScore4Label,
      strings.csatScore5Label,
    ][score - 1] ?? '';

  const headline = !rated
    ? strings.csatPrompt
    : ratedThisSession
      ? strings.csatThanks
      : strings.csatRatedReadonly;

  const submitComment = (): void => {
    const score = localScore ?? ticket.csatScore;
    const text = comment.trim();
    if (score == null || text.length === 0) return;
    ClarioDesk.submitCsat(ticket.id, score, { comment: text }).catch(() => {});
  };

  const rate = (score: number): void => {
    if (commentTimer.current != null) clearTimeout(commentTimer.current);
    const text = comment.trim();
    setLocalScore(score);
    setSubmitting(true);
    setFailed(false);
    setCommentExpanded(false);
    ClarioDesk.submitCsat(ticket.id, score, text.length > 0 ? { comment: text } : undefined).then(
      () => setSubmitting(false),
      () => {
        setLocalScore(null);
        setSubmitting(false);
        setFailed(true);
      }
    );
  };

  const onCommentChange = (next: string): void => {
    setComment(next);
    if (commentTimer.current != null) clearTimeout(commentTimer.current);
    commentTimer.current = setTimeout(submitComment, 700);
  };

  const collapseComment = (): void => {
    if (commentTimer.current != null) clearTimeout(commentTimer.current);
    submitComment();
    setCommentExpanded(false);
  };

  const savedComment = (ticket.csatComment ?? '').trim();
  const hasTypedComment = comment.trim().length > 0;

  return (
    <View
      style={{
        marginHorizontal: 12,
        marginTop: 8,
        backgroundColor: theme.componentBackground,
        borderRadius: Math.max(theme.cornerRadius, 14),
        borderWidth: theme.borderWidth,
        borderColor: theme.componentBorder,
        paddingHorizontal: 16,
        paddingTop: 14,
        paddingBottom: 12,
      }}
    >
      <Text
        style={{
          textAlign: 'center',
          color: theme.primaryText,
          fontSize: 13.5,
          fontWeight: '600',
          fontFamily: theme.fontFamily,
        }}
      >
        {headline}
      </Text>

      {/* Face tray */}
      <View
        style={{
          marginTop: 12,
          backgroundColor: theme.background,
          borderRadius: 16,
          borderWidth: theme.borderWidth,
          borderColor: theme.componentBorder,
          paddingHorizontal: 4,
          paddingVertical: 4,
          flexDirection: 'row',
          justifyContent: 'space-between',
        }}
      >
        {FACES.map((face, idx) => {
          const score = idx + 1;
          const selected = rated && score === shownScore;
          const dimmed = rated && !selected;
          const disabled = readOnly || submitting;
          return (
            <Pressable
              key={score}
              accessibilityRole="button"
              accessibilityState={{ disabled, selected }}
              accessibilityLabel={faceLabel(score)}
              disabled={disabled}
              onPress={() => rate(score)}
              style={{
                flex: 1,
                paddingVertical: 8,
                borderRadius: 12,
                minHeight: 44,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: selected ? withAlpha(theme.primary, 0.14) : 'transparent',
                opacity: submitting && selected ? 0.5 : dimmed ? 0.3 : 1,
              }}
            >
              <Text
                style={{
                  fontSize: 24,
                  // Selected face pops a touch larger; the rest sit calm.
                  transform: [{ scale: selected ? 1.12 : 1 }],
                }}
              >
                {face}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {rated ? (
        <Text
          style={{
            marginTop: 8,
            textAlign: 'center',
            color: theme.secondaryText,
            fontSize: 12,
            fontWeight: '600',
            fontFamily: theme.fontFamily,
          }}
        >
          {faceLabel(shownScore)}
        </Text>
      ) : null}

      {failed ? (
        <Text style={{ marginTop: 8, textAlign: 'center', color: theme.error, fontSize: 12, fontFamily: theme.fontFamily }}>
          {strings.csatSaveError}
        </Text>
      ) : null}

      {canComment ? (
        commentExpanded ? (
          <View style={{ marginTop: 12 }}>
            <View
              style={{
                backgroundColor: theme.background,
                borderRadius: theme.cornerRadius,
                borderWidth: theme.borderWidth,
                borderColor: theme.componentBorder,
                paddingHorizontal: 12,
                paddingVertical: 2,
              }}
            >
              <TextInput
                autoFocus
                multiline
                maxLength={1000}
                value={comment}
                onChangeText={onCommentChange}
                onSubmitEditing={collapseComment}
                placeholder={strings.csatCommentHint}
                placeholderTextColor={theme.placeholderText}
                style={{ color: theme.primaryText, fontSize: 14, paddingVertical: 8, fontFamily: theme.fontFamily }}
              />
            </View>
            <Pressable
              accessibilityRole="button"
              onPress={collapseComment}
              style={{ alignSelf: 'flex-end', marginTop: 6, padding: 6 }}
            >
              <Text style={{ color: theme.primary, fontSize: 13, fontWeight: '600', fontFamily: theme.fontFamily }}>
                {strings.csatCommentDone}
              </Text>
            </Pressable>
          </View>
        ) : (
          <Pressable
            accessibilityRole="button"
            onPress={() => setCommentExpanded(true)}
            style={{
              marginTop: 12,
              alignSelf: 'center',
              flexDirection: 'row',
              alignItems: 'center',
              paddingHorizontal: 10,
              paddingVertical: 6,
            }}
          >
            <Text style={{ color: theme.primary, fontSize: 15, marginRight: 6 }}>
              {hasTypedComment ? '✎' : '＋'}
            </Text>
            <Text style={{ color: theme.primary, fontSize: 13, fontWeight: '600', fontFamily: theme.fontFamily }}>
              {hasTypedComment ? strings.csatEditComment : strings.csatAddComment}
            </Text>
          </Pressable>
        )
      ) : savedComment.length > 0 ? (
        <Text
          style={{
            marginTop: 8,
            textAlign: 'center',
            fontStyle: 'italic',
            color: theme.secondaryText,
            fontSize: 13,
            fontFamily: theme.fontFamily,
          }}
        >
          {`“${savedComment}”`}
        </Text>
      ) : null}
    </View>
  );
}

function withAlpha(color: string, alpha: number): string {
  const s = color.trim();
  if (s.startsWith('#')) {
    let hex = s.slice(1);
    if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('');
    if (hex.length >= 6) {
      const n = parseInt(hex.slice(0, 6), 16);
      return `rgba(${(n >> 16) & 0xff}, ${(n >> 8) & 0xff}, ${n & 0xff}, ${alpha})`;
    }
  }
  return s;
}
