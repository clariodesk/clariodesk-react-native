/**
 * New conversation (parity with the Flutter `new_conversation_view`): a single
 * autofocused composer with no subject field. The end user is never asked for a
 * subject, but the create-ticket endpoint still requires one (min 1), so we
 * derive it from the first message body — byte-identical to Flutter. On success
 * the route is replaced with the created thread; on failure an inline
 * tap-to-retry preserves the typed body.
 */
import * as React from 'react';
import { useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';

import { ClarioDesk, type OutgoingAttachment } from '../../index';
import { AppBar } from '../components/AppBar';
import { Avatar, withAlpha } from '../components/Avatar';
import { Composer } from '../components/Composer';
import { useUi } from '../context';
import { deriveSubject } from '../derive-subject';
import { usePicker } from '../picker-context';

/** The composer body, reused by the inbox empty-state shortcut. */
export function NewConversationBody({
  onCreated,
}: {
  onCreated: (ticketId: string) => void;
}): React.ReactElement {
  const { theme, strings } = useUi();
  const picker = usePicker();
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [lastBody, setLastBody] = useState<string | null>(null);
  const [lastAttachments, setLastAttachments] = useState<OutgoingAttachment[]>([]);

  const create = (body: string, attachments: OutgoingAttachment[]): void => {
    setSending(true);
    setFailed(false);
    setLastBody(body);
    setLastAttachments(attachments);
    // Attachment-only first message has no body to derive a subject from — fall
    // back to the file name (parity with the Flutter new_conversation_view).
    const subjectSource =
      body.length > 0
        ? body
        : attachments.length > 0
          ? (attachments[0]?.filename ?? 'Attachment')
          : '';
    ClarioDesk.createTicket({
      subject: deriveSubject(subjectSource),
      body,
      ...(attachments.length > 0 ? { attachments } : {}),
    }).then(
      (res) => onCreated(res.ticket.id),
      () => {
        setSending(false);
        setFailed(true);
      }
    );
  };

  return (
    <View style={{ flex: 1 }}>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 }}>
        {/* Friendly hero — parity with the Swift new-conversation screen. */}
        <Avatar size={64} />
        <Text
          style={{
            marginTop: 16,
            color: theme.primaryText,
            fontSize: 19,
            fontWeight: '600',
            textAlign: 'center',
            fontFamily: theme.fontFamily,
          }}
        >
          {strings.emptyInboxTitle}
        </Text>
        <Text
          style={{
            marginTop: 4,
            color: theme.secondaryText,
            fontSize: 13.5,
            textAlign: 'center',
            fontFamily: theme.fontFamily,
          }}
        >
          {strings.supportName}
        </Text>
        {failed && lastBody != null ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => create(lastBody, lastAttachments)}
            style={{
              marginTop: 16,
              flexDirection: 'row',
              alignItems: 'center',
              borderRadius: 999,
              paddingHorizontal: 14,
              paddingVertical: 8,
              backgroundColor: withAlpha(theme.error, 0.1),
            }}
          >
            <Text style={{ color: theme.error, fontSize: 16, marginRight: 6 }}>↻</Text>
            <Text style={{ color: theme.error, fontSize: 13, fontWeight: '500', fontFamily: theme.fontFamily }}>
              {strings.sendFailedRetry}
            </Text>
          </Pressable>
        ) : null}
      </View>
      {sending ? (
        <View style={{ paddingBottom: 12 }}>
          <ActivityIndicator size="small" color={theme.primary} />
        </View>
      ) : (
        <Composer picker={picker} autofocus onSend={create} />
      )}
    </View>
  );
}

export function NewConversationScreen(): React.ReactElement {
  const { theme, strings, replace } = useUi();
  return (
    <View style={{ flex: 1, backgroundColor: theme.background }}>
      <AppBar title={strings.newConversationCta} />
      <NewConversationBody onCreated={(id) => replace({ name: 'thread', ticketId: id })} />
    </View>
  );
}
