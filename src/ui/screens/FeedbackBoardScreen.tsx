/**
 * Feedback board — post list (docs/FEEDBACK_BOARD_IN_APP_SURFACE). Browse
 * feature requests, upvote inline, open one for its thread, or post an idea.
 * Sits on the headless `ClarioDesk.feedback.*` API. Parity with the Flutter +
 * Swift prebuilt UIs.
 */
import * as React from 'react';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Modal,
  Pressable,
  Text,
  TextInput,
  View,
} from 'react-native';

import { ClarioDesk, type FeedbackPost, type FeedbackStatus } from '../../index';
import { AppBar } from '../components/AppBar';
import { useUi } from '../context';

export function FeedbackBoardScreen(): React.ReactElement {
  const { theme, push } = useUi();
  const [posts, setPosts] = useState<FeedbackPost[] | null>(null);
  const [errored, setErrored] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);

  const load = useCallback(async () => {
    setErrored(false);
    try {
      const page = await ClarioDesk.feedback.listPosts();
      setPosts(page.posts);
    } catch {
      setErrored(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <View style={{ flex: 1, backgroundColor: theme.background }}>
      <AppBar
        title="Feedback"
        action={
          <Pressable
            accessibilityLabel="Post an idea"
            onPress={() => setComposerOpen(true)}
            hitSlop={8}
          >
            <Text style={{ color: theme.primary, fontSize: 26, lineHeight: 28 }}>
              +
            </Text>
          </Pressable>
        }
      />
      {posts == null && !errored ? (
        <ActivityIndicator style={{ marginTop: 40 }} color={theme.primary} />
      ) : errored ? (
        <Pressable onPress={load} style={{ padding: 24 }}>
          <Text style={{ color: theme.secondaryText, textAlign: 'center' }}>
            Couldn't load. Tap to retry.
          </Text>
        </Pressable>
      ) : posts!.length === 0 ? (
        <Text
          style={{
            color: theme.secondaryText,
            textAlign: 'center',
            padding: 24,
          }}
        >
          No posts yet — be the first to share an idea.
        </Text>
      ) : (
        <FlatList
          data={posts!}
          keyExtractor={(p) => p.id}
          onRefresh={load}
          refreshing={false}
          renderItem={({ item }) => (
            <PostRow
              post={item}
              onOpen={() => push({ name: 'boardPost', postId: item.id })}
            />
          )}
          ItemSeparatorComponent={() => (
            <View style={{ height: 1, backgroundColor: theme.componentBorder }} />
          )}
        />
      )}
      <Modal
        visible={composerOpen}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setComposerOpen(false)}
      >
        <ComposerSheet
          onClose={() => setComposerOpen(false)}
          onCreated={() => {
            setComposerOpen(false);
            void load();
          }}
        />
      </Modal>
    </View>
  );
}

function PostRow({
  post,
  onOpen,
}: {
  post: FeedbackPost;
  onOpen: () => void;
}): React.ReactElement {
  const { theme } = useUi();
  const [voted, setVoted] = useState(post.hasVoted);
  const [count, setCount] = useState<number | null>(post.voteCount);
  const [busy, setBusy] = useState(false);

  const toggle = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    const willVote = !voted;
    setVoted(willVote);
    setCount((c) => (c == null ? c : c + (willVote ? 1 : -1)));
    try {
      const r = willVote
        ? await ClarioDesk.feedback.vote(post.id)
        : await ClarioDesk.feedback.unvote(post.id);
      setVoted(r.hasVoted);
      setCount(r.voteCount);
    } catch {
      setVoted(!willVote);
      setCount((c) => (c == null ? c : c + (willVote ? -1 : 1)));
    } finally {
      setBusy(false);
    }
  }, [busy, voted, post.id]);

  return (
    <Pressable
      onPress={onOpen}
      style={{
        flexDirection: 'row',
        paddingHorizontal: 16,
        paddingVertical: 12,
        alignItems: 'flex-start',
      }}
    >
      <VotePill voted={voted} count={count} onPress={toggle} />
      <View style={{ flex: 1, marginLeft: 12 }}>
        <Text
          style={{ color: theme.primaryText, fontSize: 15, fontWeight: '600' }}
        >
          {post.title}
        </Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 4 }}>
          <StatusChip status={post.status} />
          <Text
            style={{ color: theme.secondaryText, fontSize: 12, marginLeft: 8 }}
          >
            {post.commentCount} comments
          </Text>
        </View>
      </View>
    </Pressable>
  );
}

export function VotePill({
  voted,
  count,
  onPress,
}: {
  voted: boolean;
  count: number | null;
  onPress: () => void;
}): React.ReactElement {
  const { theme } = useUi();
  return (
    <Pressable
      onPress={onPress}
      style={{
        width: 48,
        paddingVertical: 6,
        alignItems: 'center',
        borderRadius: 8,
        borderWidth: 1,
        borderColor: voted ? theme.primary : theme.componentBorder,
        backgroundColor: voted
          ? theme.primary + '24'
          : theme.componentBackground,
      }}
    >
      <Text style={{ color: voted ? theme.primary : theme.secondaryText }}>
        ▲
      </Text>
      <Text
        style={{
          color: voted ? theme.primary : theme.primaryText,
          fontSize: 13,
          fontWeight: '700',
        }}
      >
        {count == null ? '–' : String(count)}
      </Text>
    </Pressable>
  );
}

export function StatusChip({
  status,
}: {
  status: FeedbackStatus;
}): React.ReactElement {
  const { theme } = useUi();
  const color = status.colorHex ?? theme.secondaryText;
  return (
    <View
      style={{
        paddingHorizontal: 8,
        paddingVertical: 2,
        borderRadius: 6,
        backgroundColor: color + '24',
      }}
    >
      <Text style={{ color, fontSize: 11, fontWeight: '600' }}>
        {status.label}
      </Text>
    </View>
  );
}

function ComposerSheet({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: () => void;
}): React.ReactElement {
  const { theme } = useUi();
  const [title, setTitle] = useState('');
  const [details, setDetails] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = useCallback(async () => {
    if (title.trim().length < 3 || busy) return;
    setBusy(true);
    setError(null);
    try {
      await ClarioDesk.feedback.submitPost({
        title: title.trim(),
        body: details.trim() || undefined,
      });
      onCreated();
    } catch {
      setBusy(false);
      setError("Couldn't post. Try again.");
    }
  }, [title, details, busy, onCreated]);

  const input = {
    backgroundColor: theme.componentBackground,
    borderColor: theme.componentBorder,
    borderWidth: 1,
    borderRadius: 8,
    padding: 10,
    color: theme.primaryText,
    marginBottom: 8,
  } as const;

  return (
    <View style={{ flex: 1, backgroundColor: theme.background, padding: 16 }}>
      <View
        style={{
          flexDirection: 'row',
          justifyContent: 'space-between',
          marginBottom: 12,
        }}
      >
        <Text
          style={{ color: theme.primaryText, fontSize: 16, fontWeight: '700' }}
        >
          Post an idea
        </Text>
        <Pressable onPress={onClose} hitSlop={8}>
          <Text style={{ color: theme.secondaryText }}>Cancel</Text>
        </Pressable>
      </View>
      <TextInput
        placeholder="Title"
        placeholderTextColor={theme.placeholderText}
        value={title}
        onChangeText={setTitle}
        style={input}
      />
      <TextInput
        placeholder="Details (optional)"
        placeholderTextColor={theme.placeholderText}
        value={details}
        onChangeText={setDetails}
        multiline
        numberOfLines={3}
        style={[input, { height: 80, textAlignVertical: 'top' }]}
      />
      {error != null && (
        <Text style={{ color: theme.error, fontSize: 12, marginBottom: 8 }}>
          {error}
        </Text>
      )}
      <Pressable
        onPress={submit}
        disabled={busy || title.trim().length < 3}
        style={{
          backgroundColor: theme.primary,
          borderRadius: 8,
          padding: 12,
          alignItems: 'center',
          opacity: busy || title.trim().length < 3 ? 0.5 : 1,
        }}
      >
        <Text style={{ color: theme.onPrimary, fontWeight: '600' }}>
          {busy ? 'Posting…' : 'Post'}
        </Text>
      </Pressable>
    </View>
  );
}
