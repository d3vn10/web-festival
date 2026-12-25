# WebFest Security Specification

## 1. Data Invariants
- Every `/songs/{songId}` document represents a public catalog entry with valid metadata and links to external media assets (`.mid`, optional cover art, optional audio, optional 10s preview snippet). No raw binary blobs are stored in Firestore. Optional `difficulties` map keys must be a subset of `['lead', 'bass', 'drums', 'keys', 'vocals']` with values either `null` or integers `1..5`.
- `songId`, `userId`, and `ownerId`/`holderId` fields must match `^[a-zA-Z0-9_\-]+$` and be 1..128 characters.
- Only verified admins (`request.auth.token.email_verified == true` and either `devanferreira@gmail.com` or an existing `/admins/{uid}` document) may create, update, or delete `/songs/{songId}` documents.
- `/profiles/{userId}` stores only public display name and avatar (`preset:*` or `https?://` / `/` URL)—never email or PII. Only the verified owner can create or update their own profile.
- `/songs/{songId}/leaderboards/{chartKey}/entries/{userId}` stores at most one personal-best score per user per `(songId, instrument, difficulty)` chart where `/songs/{songId}` exists. Only the verified owner can write their own entry, and updates cannot downgrade score/accuracy/bestStreak (except profile name/avatar sync with equal stats).
- `/topScores/{scoreKey}` mirrors the current #1 record holder. Writes must atomically match the user's score entry via `getAfter()`, and updates may only replace #1 with a strictly higher score (or sync the current holder's displayName/avatarUrl).
- `/rooms/{code}` supports verified users creating/joining/leaving multiplayer lobbies of at most 4 members. Players may only modify their own entry inside `players[request.auth.uid]`; only the room host may transition room status (`waiting`, `countdown`, `playing`, `results`), active song metadata, `phaseSeq`, or `transitionDeadline` (with an optional auto-start check when transitioning `'countdown' -> 'playing'` after `transitionDeadline` elapses). List queries are restricted to rooms where `request.auth.uid in resource.data.memberIds`.
- `/rooms/{code}/suggestions/{suggestionId}` stores songs suggested/queued by current room members. Creation requires parent room membership, `suggestedBy == request.auth.uid`, and an existing `/songs/{songId}` document; deletes are restricted to the suggester or room host; non-members lose access immediately upon leaving or room deletion.
- All timestamps (`createdAt`, `updatedAt`) strictly match `request.time`; `createdAt` and ownership fields are immutable after create.
- Unmatched paths are denied by default.

## 2. "Dirty Dozen" Attack Payloads (Expected: PERMISSION_DENIED)
1. **Unauthenticated song or score create**: Writing `/songs/*`, `/profiles/*`, or `/songs/*/leaderboards/*/entries/*` without auth.
2. **Non-admin song create**: Authenticated non-admin user tries to create `/songs/evil-track`.
3. **Unverified admin email spoof**: Token with `email: "devanferreira@gmail.com"` and `email_verified: false`.
4. **Shadow field injection**: Sending an extra ghost field (`isVerified: true`, `email: "a@b.com"`) to `/profiles/{uid}` or `/songs/{songId}`.
5. **Identity spoofing**: Creating a profile or score entry with `userId` != `request.auth.uid`, or claiming `/topScores/{key}` with another player's `holderId`.
6. **Top score forgery without matching entry**: Writing `/topScores/{key}` with `score: 9999999` without an atomic matching entry write via `writeBatch`.
7. **Top score downgrade / theft**: Updating `/topScores/{key}` with `score <= existing().score` when not the current holder.
8. **Score entry downgrade**: Overwriting personal-best entry with a lower `score`.
9. **Timestamp spoofing**: Passing a client timestamp instead of `serverTimestamp()` for `createdAt` or `updatedAt`.
10. **ID / URL / avatar poisoning**: Passing `javascript:alert(1)` in `avatarUrl`/`previewUrl`, or oversized strings (>32 name, >512 avatar, >1024 media URL).
11. **Room overfill / hijacking**: Adding a 5th player to `/rooms/{code}`, forging another user's entry into `memberIds`, or listing rooms you don't belong to.
12. **Admin self-elevation / enumeration**: Writing or listing `/admins`.
