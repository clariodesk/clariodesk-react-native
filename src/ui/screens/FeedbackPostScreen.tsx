/**
 * Feedback post detail — body, status, vote, and the public comment thread with
 * an inline composer. Sits on `ClarioDesk.feedback.post/vote/comment`.
 */
import * as React from 'react';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from 'react-native';

import {
  ClarioDesk,
  type FeedbackComment,
  type FeedbackPost,
  type FeedbackPostDetail,
} from '../../index';
import { AppBar } from '../components/AppBar';
import { useUi } from '../context';
import { VotePill } from './FeedbackBoardScreen';

export function FeedbackPostScreen({
  postId,
}: {
  postId: string;
}): React.ReactElement {
  const { theme } = useUi();
  const [detail, setDetail] = useState<FeedbackPostDetail | null>(null);
  const [errored, setErrored] = useState(false);
  const [comment, setComment] = useState('');
  const [posting, setPosting] = useState(false);

  const load = useCallback(async () => {
    setErrored(false);
    try {
      setDetail(await ClarioDesk.feedback.post(postId));
    } catch {
      setErrored(true);
    }
  }, [postId]);

  useEffect(() => {
    void load();
  }, [load]);

  const send = useCallback(async () => {
    const body = comment.trim();
    if (!body || posting) return;
    setPosting(true);
    try {
      await ClarioDesk.feedback.comment(postId, body);
      setComment('');
      await load();
    } catch {
      // Leave the text for a retry.
    } finally {
      setPosting(false);
    }
  }, [comment, posting, postId, load]);

  return (
    <View style={{ flex: 1, backgroundColor: theme.background }}>
      <AppBar title="Post" />
      {detail == null && !errored ? (
        <ActivityIndicator style={{ marginTop: 40 }} color={theme.primary} />
      ) : errored || detail == null ? (
        <Pressable onPress={load} style={{ padding: 24 }}>
          <Text style={{ color: theme.secondaryText, textAlign: 'center' }}>
            Couldn't load. Tap to retry.
          </Text>
        </Pressable>
      ) : (
        <ScrollView contentContainerStyle={{ padding: 16 }}>
          <PostHeader post={detail.post} />
          <View
            style={{
              height: 1,
              backgroundColor: theme.componentBorder,
              marginVertical: 16,
            }}
          />
          <Text
            style={{
              color: theme.secondaryText,
              fontSize: 12,
              fontWeight: '600',
              marginBottom: 8,
            }}
          >
            {detail.comments.length} comments
          </Text>
          {detail.comments.map((c) => (
            <CommentRow key={c.id} comment={c} />
          ))}
        </ScrollView>
      )}
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          padding: 12,
          borderTopWidth: 1,
          borderTopColor: theme.componentBorder,
          backgroundColor: theme.background,
        }}
      >
        <TextInput
          placeholder="Add a comment…"
          placeholderTextColor={theme.placeholderText}
          value={comment}
          onChangeText={setComment}
          style={{
            flex: 1,
            backgroundColor: theme.componentBackground,
            borderRadius: 20,
            borderWidth: 1,
            borderColor: theme.componentBorder,
            paddingHorizontal: 14,
            paddingVertical: 8,
            color: theme.primaryText,
          }}
        />
        <Pressable
          onPress={send}
          disabled={posting || comment.trim().length === 0}
          hitSlop={8}
          style={{ marginLeft: 8 }}
        >
          <Text style={{ color: theme.primary, fontSize: 16 }}>Send</Text>
        </Pressable>
      </View>
    </View>
  );
}

function PostHeader({ post }: { post: FeedbackPost }): React.ReactElement {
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
    <View style={{ flexDirection: 'row', alignItems: 'flex-start' }}>
      <VotePill voted={voted} count={count} onPress={toggle} />
      <View style={{ flex: 1, marginLeft: 14 }}>
        <Text
          style={{ color: theme.primaryText, fontSize: 18, fontWeight: '700' }}
        >
          {post.title}
        </Text>
        {post.body != null && post.body.length > 0 && (
          <Text
            style={{ color: theme.secondaryText, fontSize: 14, marginTop: 6 }}
          >
            {post.body}
          </Text>
        )}
      </View>
    </View>
  );
}

function CommentRow({
  comment,
}: {
  comment: FeedbackComment;
}): React.ReactElement {
  const { theme } = useUi();
  const name = comment.isTeam ? 'Team' : (comment.authorName ?? 'Anonymous');
  return (
    <View style={{ marginBottom: 12 }}>
      <Text
        style={{
          color: comment.isTeam ? theme.primary : theme.primaryText,
          fontSize: 12,
          fontWeight: '700',
        }}
      >
        {name}
      </Text>
      <Text style={{ color: theme.secondaryText, fontSize: 14, marginTop: 2 }}>
        {comment.body}
      </Text>
    </View>
  );
}
