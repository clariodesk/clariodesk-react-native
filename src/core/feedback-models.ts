// Feedback-board models (in-app SDK surface, docs/FEEDBACK_BOARD_IN_APP_SURFACE).
// Byte-for-byte parity with the Flutter SDK's feedback models and the server's
// `/v1/sdk/feedback/*` wire shapes (which share the public web board serializer),
// so the in-app board, the web board, and every SDK render identical data.

export interface FeedbackStatus {
  key: string;
  label: string;
  colorHex: string | null;
}

export interface FeedbackCategory {
  slug: string;
  label: string;
  colorHex: string | null;
}

export interface FeedbackBoard {
  name: string;
  description: string | null;
  accentHex: string | null;
  hideVoteCounts: boolean;
  changelogEnabled: boolean;
  /** `verified_only` (posts go live) or `hold_for_review` (held for moderation). */
  postGate: string;
  statuses: FeedbackStatus[];
  categories: FeedbackCategory[];
}

export interface FeedbackPost {
  id: string;
  title: string;
  body: string | null;
  /** Null when the board hides vote counts (a Pro flag); otherwise the tally. */
  voteCount: number | null;
  commentCount: number;
  hasVoted: boolean;
  pinned: boolean;
  etaText: string | null;
  createdAt: Date;
  status: FeedbackStatus;
  category: FeedbackCategory | null;
  /** Null renders as "Anonymous". Team/agent content never appears here. */
  authorName: string | null;
}

export interface FeedbackComment {
  id: string;
  body: string;
  createdAt: Date;
  /** True for agent-authored comments (render as the team, never a named agent). */
  isTeam: boolean;
  authorName: string | null;
}

export interface FeedbackPostDetail {
  post: FeedbackPost;
  comments: FeedbackComment[];
}

export interface ChangelogEntry {
  id: string;
  title: string;
  body: string;
  publishedAt: Date | null;
}

export interface FeedbackPostCreated {
  id: string;
  held: boolean;
}

// ── fromJson ──────────────────────────────────────────────────────────────

function intOrNull(v: unknown): number | null {
  return typeof v === 'number' ? v : null;
}

function statusFromJson(json: Record<string, unknown>): FeedbackStatus {
  return {
    key: json.key as string,
    label: json.label as string,
    colorHex: (json.colorHex as string | null) ?? null,
  };
}

function categoryFromJson(json: Record<string, unknown>): FeedbackCategory {
  return {
    slug: json.slug as string,
    label: json.label as string,
    colorHex: (json.colorHex as string | null) ?? null,
  };
}

export function feedbackBoardFromJson(
  json: Record<string, unknown>
): FeedbackBoard {
  const board = json.board as Record<string, unknown>;
  return {
    name: board.name as string,
    description: (board.description as string | null) ?? null,
    accentHex: (board.brandingAccentHex as string | null) ?? null,
    hideVoteCounts: board.hideVoteCounts === true,
    changelogEnabled: board.changelogEnabled !== false,
    postGate: (board.postGate as string) ?? 'verified_only',
    statuses: (json.statuses as Record<string, unknown>[]).map(statusFromJson),
    categories: (json.categories as Record<string, unknown>[]).map(
      categoryFromJson
    ),
  };
}

export function feedbackPostFromJson(
  json: Record<string, unknown>
): FeedbackPost {
  const cat = json.category as Record<string, unknown> | null;
  const author = json.author as Record<string, unknown> | null;
  return {
    id: json.id as string,
    title: json.title as string,
    body: (json.body as string | null) ?? null,
    voteCount: intOrNull(json.voteCount),
    commentCount: intOrNull(json.commentCount) ?? 0,
    hasVoted: json.hasVoted === true,
    pinned: json.pinned === true,
    etaText: (json.etaText as string | null) ?? null,
    createdAt: new Date(json.createdAt as string),
    status: statusFromJson(json.status as Record<string, unknown>),
    category: cat == null ? null : categoryFromJson(cat),
    authorName: author == null ? null : ((author.name as string | null) ?? null),
  };
}

export function feedbackCommentFromJson(
  json: Record<string, unknown>
): FeedbackComment {
  const author = json.author as Record<string, unknown> | null;
  return {
    id: json.id as string,
    body: json.body as string,
    createdAt: new Date(json.createdAt as string),
    isTeam: json.isTeam === true,
    authorName: author == null ? null : ((author.name as string | null) ?? null),
  };
}

export function feedbackPostDetailFromJson(
  json: Record<string, unknown>
): FeedbackPostDetail {
  return {
    post: feedbackPostFromJson(json.post as Record<string, unknown>),
    comments: (json.comments as Record<string, unknown>[]).map(
      feedbackCommentFromJson
    ),
  };
}

export function changelogEntryFromJson(
  json: Record<string, unknown>
): ChangelogEntry {
  const published = json.publishedAt as string | null;
  return {
    id: json.id as string,
    title: json.title as string,
    body: (json.body as string) ?? '',
    publishedAt: published == null ? null : new Date(published),
  };
}

export function feedbackPostCreatedFromJson(
  json: Record<string, unknown>
): FeedbackPostCreated {
  const post = json.post as Record<string, unknown>;
  return { id: post.id as string, held: json.held === true };
}
