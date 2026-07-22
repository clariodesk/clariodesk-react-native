/**
 * Every user-facing string in the pre-built UI (1:1 with the Flutter
 * `ClarioDeskStrings`).
 *
 * Two jobs: (1) keep agent jargon out of the end-user UI — never "ticket" or
 * raw statuses; (2) make the UI localization-ready (English defaults, host
 * overrides for copy or language). v1 ships English defaults + override only.
 */

export interface ClarioDeskStrings {
  /** Inbox app-bar title. Never "Tickets". */
  inboxTitle: string;
  /** Hero headline on the new-conversation / empty-inbox screen. */
  emptyInboxTitle: string;
  newConversationCta: string;
  composerHint: string;
  sendLabel: string;
  attachLabel: string;
  /** Shown instead of raw `open`/`pending` statuses (Active section header). */
  activeBadge: string;
  /** Shown instead of raw `resolved`/`closed` statuses (Resolved section). */
  resolvedBadge: string;
  /** Inbox chip when support replied + customer hasn't read it. */
  yourTurn: string;
  /** Inbox preview line on a brand-new active conversation with no reply yet. */
  awaitingReply: string;
  /** Prefix on the inbox preview when the newest message is the customer's own. */
  youPrefix: string;
  /** Hint above the composer on a resolved/closed thread. */
  reopenHint: string;
  /** Label for the Reply button shown in place of the composer on a settled thread. */
  reopenButton: string;
  activeNow: string;
  supportName: string;
  sendFailedRetry: string;
  loadError: string;
  /** A11y-only status announced on an own message support has read. */
  readReceiptLabel: string;
  /** Suffix after `supportName` for the typing indicator's a11y announcement. */
  typingLabel: string;
  /** App-wide connection banner copy. */
  reconnectingStatus: string;
  offlineStatus: string;
  sessionEndedStatus: string;
  /** Per-conversation sync hint (recovering/catchingUp). */
  updatingStatus: string;
  bugReportTitle: string;
  bugReportRowLabel: string;
  bugDescriptionHint: string;
  bugSubmitLabel: string;
  deviceInfoDisclosure: string;
  screenshotLabel: string;
  removeLabel: string;
  /** Attachment picker bottom-sheet options + bubble placeholders. */
  attachSheetTitle: string;
  attachPhotoLabel: string;
  attachCameraLabel: string;
  attachVideoLabel: string;
  attachFileLabel: string;
  /** Generic cancel/dismiss action (attachment sheet). */
  cancelLabel: string;
  attachmentProcessing: string;
  attachmentUnavailable: string;
  attachmentSendError: string;
  /** Fullscreen viewer "save image" action + failure message. */
  attachmentSaveLabel: string;
  attachmentSaveError: string;
  /** CSAT prompt shown above the composer on a resolved/closed thread. */
  csatPrompt: string;
  csatThanks: string;
  csatCommentHint: string;
  csatAddComment: string;
  csatEditComment: string;
  csatCommentDone: string;
  csatRatedReadonly: string;
  csatSaveError: string;
  /** A11y labels for the five rating faces (😔😕😐🙂😄), low→high. */
  csatScore1Label: string;
  csatScore2Label: string;
  csatScore3Label: string;
  csatScore4Label: string;
  csatScore5Label: string;
}

/** English defaults — the full override surface a host can deep-merge over. */
export const DEFAULT_STRINGS: ClarioDeskStrings = {
  inboxTitle: 'Messages',
  emptyInboxTitle: 'How can we help?',
  newConversationCta: 'New conversation',
  composerHint: 'Type a message…',
  sendLabel: 'Send',
  attachLabel: 'Attach',
  activeBadge: 'Active',
  resolvedBadge: 'Resolved',
  yourTurn: 'Your turn',
  awaitingReply: 'Awaiting reply',
  youPrefix: 'You: ',
  reopenHint: 'Replying will reopen this conversation.',
  reopenButton: 'Reply to reopen this conversation',
  activeNow: 'Active now',
  supportName: 'Support',
  sendFailedRetry: "Couldn't send. Tap to retry.",
  loadError: "Couldn't load. Tap to retry.",
  readReceiptLabel: 'Read',
  typingLabel: 'is typing…',
  reconnectingStatus: 'Reconnecting…',
  offlineStatus: 'Offline — showing saved messages',
  sessionEndedStatus: 'Session ended — please reopen',
  updatingStatus: 'Updating…',
  bugReportTitle: 'Report a problem',
  bugReportRowLabel: 'Bug report',
  bugDescriptionHint: 'What went wrong?',
  bugSubmitLabel: 'Send report',
  deviceInfoDisclosure: "We'll include your device info",
  screenshotLabel: 'Screenshot',
  removeLabel: 'Remove',
  attachSheetTitle: 'Add to conversation',
  attachPhotoLabel: 'Photo',
  attachCameraLabel: 'Camera',
  attachVideoLabel: 'Video',
  attachFileLabel: 'File',
  cancelLabel: 'Cancel',
  attachmentProcessing: 'Processing…',
  attachmentUnavailable: 'Unavailable',
  attachmentSendError: "Couldn't attach. Tap the message to retry.",
  attachmentSaveLabel: 'Save',
  attachmentSaveError: "Couldn't save the image.",
  csatPrompt: 'How was your support?',
  csatThanks: 'Thanks for your feedback!',
  csatCommentHint: 'Add a comment…',
  csatAddComment: 'Add a comment',
  csatEditComment: 'Edit comment',
  csatCommentDone: 'Done',
  csatRatedReadonly: 'You rated this conversation',
  csatSaveError: "Couldn't save — tap to retry.",
  csatScore1Label: 'Terrible',
  csatScore2Label: 'Bad',
  csatScore3Label: 'Okay',
  csatScore4Label: 'Good',
  csatScore5Label: 'Great',
};

/** Deep-merge (flat, one level — the strings shape is flat) host overrides. */
export function resolveStrings(
  overrides: Partial<ClarioDeskStrings> | undefined
): ClarioDeskStrings {
  if (overrides == null) return DEFAULT_STRINGS;
  return { ...DEFAULT_STRINGS, ...overrides };
}
