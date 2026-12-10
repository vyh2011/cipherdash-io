# Security Specification — CipherDash.IO Global Leaderboard

## 1. Data Invariants
1. **Identity Integrity**: Every `leaderboard_entries/{entryId}` document created by a client must have `uid == request.auth.uid` and `request.auth.token.email_verified == true`.
2. **80-Letter & 50% Accuracy Consistency**: Every submitted run must satisfy `totalLetters == 80`, `elapsedMs >= 100 && elapsedMs <= 3600000`, `accuracy >= 50 && accuracy <= 100`, `charsPerSec > 0 && charsPerSec <= 800`, and `mode in ['solo', 'room']`.
3. **Strict Public Visibility & Zero PII**: Public `get`/`list` queries on `leaderboard_entries` and `morse_leaderboard_entries` are gated by `resource.data.isPublic == true`, and documents contain no email, phone, or private account fields.
4. **Temporal Integrity & Immutability**: `createdAt == request.time` on creation; `update` and `delete` are denied so submitted leaderboard scores remain permanently retained for global rank calculation (with Top 50 rendered on the Leaderboard view).
5. **Path Hardening**: `{entryId}` must match `^[a-zA-Z0-9_\-]+$` and be at most 128 characters.

## 2. Adversarial Payloads ("Dirty Dozen+")
1. **Unauthenticated Write**: Creating a leaderboard entry with `request.auth == null` -> `PERMISSION_DENIED`.
2. **Unverified Email Write**: Creating an entry with `request.auth.token.email_verified == false` -> `PERMISSION_DENIED`.
3. **UID Spoofing**: Creating an entry where `uid != request.auth.uid` -> `PERMISSION_DENIED`.
4. **Ghost / Shadow Field**: Including `{ ..., isAdmin: true }` or `{ ..., verified: true }` -> `PERMISSION_DENIED` (`hasOnly`).
5. **Non-80 Letter Run**: Submitting `totalLetters: 91` or `totalLetters: 40` -> `PERMISSION_DENIED`.
6. **Negative or Impossible Elapsed Time**: Submitting `elapsedMs: 10` or `elapsedMs: -500` -> `PERMISSION_DENIED`.
7. **Float Elapsed Time**: Submitting `elapsedMs: 1234.5` -> `PERMISSION_DENIED` (`is int`).
8. **Player Name Overflow / Empty**: Submitting `playerName: ""` or 100-char string -> `PERMISSION_DENIED`.
9. **Client Timestamp Forgery**: Submitting a backdated `createdAt` instead of `request.time` -> `PERMISSION_DENIED`.
10. **Path Poisoning**: Writing to `leaderboard_entries/../../../admin` or 500-char ID -> `PERMISSION_DENIED`.
11. **Score Tampering / Deletion**: Attempting `updateDoc` or `deleteDoc` on an existing leaderboard entry -> `PERMISSION_DENIED`.
12. **Private Collection Scraping**: Attempting `get` or `list` on `/users/other` or `/test/connection` -> `PERMISSION_DENIED`.
13. **Low-Accuracy Key-Spam Run**: Submitting `accuracy: 49.9` or `accuracy: 25` -> `PERMISSION_DENIED`.

## 3. Player Level Profile (`/user_profiles/{userId}`) Invariants & Adversarial Checks
1. **Owner-Only Identity Binding**: `userId == request.auth.uid`, `uid == request.auth.uid`, and `request.auth.token.email_verified == true` on `get`, `create`, and `update`; `list` and `delete` are denied to prevent enumeration or profile deletion.
2. **Level & Best-Time Bounds**: `highestLevel` is a number in `[1, 100]`; `bestIoMs` and `bestMorseMs` are either `null` or integers in `[100, 3600000]`.
3. **Monotonic Best-Time & Level Integrity**: On `update`, existing non-null `bestIoMs` / `bestMorseMs` may only decrease (faster time) or stay unchanged, `highestLevel` may never decrease, `uid` and `createdAt` remain immutable, `updatedAt == request.time`, and only `['bestIoMs', 'bestMorseMs', 'highestLevel', 'updatedAt']` may change.
4. **Adversarial Rejections**: Cross-user `get`/`create`/`update`, `list` queries on `user_profiles`, ghost fields (`isAdmin: true`), `highestLevel > 100` or `< 1`, or worsening an already-recorded best time all return `PERMISSION_DENIED`.

