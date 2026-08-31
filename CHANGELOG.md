# Changelog

## 0.3.0

Adds no-loss, attention-aware support push in parity with Flutter 0.3.0.

- Prebuilt inbox/thread routes automatically assert their exact visible
  support surface; app background clears the lease immediately and resume
  restores it only if the route remains focused.
- Custom UIs can use `setVisibleSupportSurface`,
  `clearVisibleSupportSurface`, or `useVisibleSupportSurface`.
- Realtime deliveries are acknowledged only after the matching focused route
  receives a render frame. Otherwise the server sends the alert immediately,
  with a two-second maximum stale-lease fallback—never a 30-second blind spot.
- Push payloads carry only an opaque `deliveryId`; `resolvePushTarget` obtains
  the authorized ticket/inbox destination through a signed request.
- The prebuilt UI exports `openFromPush` for resolve-and-navigate handling.

## 0.2.0

Adds verified customer identity: with a host-signed or OIDC identity token,
one person's support history follows them across devices, survives logout and
login, and survives a reinstall onto a new device key. Without a token the SDK
behaves exactly as before — `identify()` with only an `externalId` remains an
unverified label, and existing integrations need no changes.

- `IdentityTokenProvider` host seam; `identify()` accepts an identity mode and
  collects a proof bound to this device's key.
- `clearIdentity()` for sign-out, ordered against `identify()` so a slow
  in-flight call can never resurrect the previous account.
- Request signature v2 carrying an identity epoch, so a request signed before
  an account switch cannot read or write after it.
- RFC 7638 device-key thumbprints.
- Forced token refresh after a proof collision.
- Push payloads no longer carry message content; the SDK fetches after
  authorizing as the current identity.
- Acknowledged device reset, and realtime reconnects over one-time grants.
- After a verified-identity failure the SDK suspends the support UI rather
  than falling back to an unverified label.
- Reports its name and version to the server, and honours remote per-feature
  switches, a minimum-version floor, and an update notice. Config parsing
  fails open; security behaviour fails closed.
- `app_suspended` is now the single terminal code for an unavailable app.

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
