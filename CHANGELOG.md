# Changelog

## 0.1.1

- Added `repository` and `bugs` links (source mirror:
  [clariodesk/clariodesk-react-native](https://github.com/clariodesk/clariodesk-react-native)).
- Documentation and code-comment cleanup. No functional or wire-contract
  changes.

## 0.1.0

First release of the React Native SDK — full parity with the Flutter SDK's
wire contract (identical signed-request bytes, method names, and state
machines), plus a prebuilt UI. Packaged as `@clariodesk/react-native` (core +
`./ui`) alongside the split-out `@clariodesk/react-native-push`.

**Auth & transport**

- Device-is-identity auth: per-request ECDSA P-256 signing over the
  `/v1/sdk/*` REST contract, byte-compatible with the backend.
- Hybrid device key: hardware-backed native module (Secure Enclave / Android
  Keystore) on dev builds / bare apps, pure-JS software fallback in Expo Go.
- Realtime over Centrifugo by default with a signed-SSE fallback (adaptive
  reconnect + `Last-Event-ID` replay).
- Durable outbox + resilience ladder: optimistic `sendMessage` with `clientId`
  reconciliation + generation guard; `retryMessage(message)` + a
  `Message.failed` flag leaves a failed send's bubble in place for tap-to-retry
  (reuses the original `clientId`, so no duplicate).

**Features**

- Two-phase message attachments (sign → direct upload → bind at send), images
  and files both directions.
- Bug reporting with auto screenshot capture, host log/screen-name seams, and
  opt-in shake-to-report.
- CSAT: end-user satisfaction rating on agent-resolve.
- `openBoard()` feedback-board screens and `openHelpCenter()` seams.

**Packaging**

- Subpath exports: `.` (headless), `./hooks` (`useTickets`, `useMessages`),
  `./ui` (prebuilt screens, pure JS — zero mandatory native), `./expo`.
- Expo config plugin + runnable bare-RN and Expo example apps.
- Push notifications ship separately as `@clariodesk/react-native-push` so
  Firebase's native code only links into apps that opt in.
