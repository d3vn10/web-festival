# WebFest Security Specification

## 1. Data Invariants
- Every `/songs/{songId}` document represents a public catalog entry with valid metadata and links to external media assets (`.mid`, optional cover art, optional audio). No raw binary blobs are stored in Firestore.
- `songId` path variables and `ownerId`/`songId` fields must match `^[a-zA-Z0-9_\-]+$` and be 1..128 characters.
- Only verified admins (`request.auth.token.email_verified == true` and either the bootstrapped admin email `devanferreira@gmail.com` or an existing `/admins/{uid}` document) may create, update, or delete `/songs/{songId}` documents.
- `ownerId` and `createdAt` are immutable after creation; `createdAt` (on create) and `updatedAt` (on create and update) must strictly equal `request.time`.
- List queries on `/songs` are constrained to `resource.data.visibility == 'public'`.
- All `/admins/{userId}` writes are denied via client SDKs; a signed-in user may only `get` their own admin marker document.
- Unmatched paths are denied by default (`match /{document=**} { allow read, write: if false; }`).

## 2. "Dirty Dozen" Attack Payloads (Expected: PERMISSION_DENIED)
1. **Unauthenticated song create**: `POST /songs/bad-song` with no auth token.
2. **Non-admin song create**: Authenticated non-admin user tries to create `/songs/evil-track`.
3. **Unverified admin email spoof**: Token with `email: "devanferreira@gmail.com"` and `email_verified: false`.
4. **Shadow field injection**: Admin sends valid Song create payload plus ghost field `isVerified: true`.
5. **Owner spoofing**: Admin sets `ownerId: "someone-else"` on create instead of `request.auth.uid`.
6. **Timestamp spoofing**: Admin passes client ISO timestamp instead of `serverTimestamp()` for `createdAt` or `updatedAt`.
7. **Immutable field tampering**: Admin updates `ownerId` or `createdAt` on an existing `/songs/{songId}` document.
8. **ID poisoning**: Document ID or `songId` contains spaces, slashes, or exceeds 128 characters.
9. **Oversized URL / string poisoning**: `title` > 240 chars or `midiUrl` > 1024 chars or `javascript:` URL scheme.
10. **Unbounded array poisoning**: `pans`, `vols`, or `crowd` array contains > 32 entries.
11. **Admin self-elevation**: Regular user writes `/admins/{uid}` with `{ enabled: true }`.
12. **Blanket admin enumeration**: User runs `list` on `/admins`.
