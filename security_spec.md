# Security Specification — CipherDash.IO Global Leaderboard

## 1. Data Invariants
1. **Identity Integrity**: Every `leaderboard_entries/{entryId}` document created by a client must have `uid == request.auth.uid` and `request.auth.token.email_verified == true`.
2. **80-Letter Consistency**: Every submitted run must satisfy `totalLetters == 80`, `elapsedMs >= 100 && elapsedMs <= 3600000`, `accuracy >= 1 && accuracy <= 100`, `charsPerSec > 0 && charsPerSec <= 100`, and `mode in ['solo', 'room']`.
3. **Strict Public Visibility & Zero PII**: Public `get`/`list` queries on `leaderboard_entries` are gated by `resource.data.isPublic == true`, and documents contain no email, phone, or private account fields.
4. **Temporal Integrity & Immutability**: `createdAt == request.time` on creation; `update` is denied so submitted leaderboard scores cannot be altered in-place, while `delete` is restricted to verified signed-in users pruning displaced public entries beyond 20th place.
5. **Path Hardening**: `{entryId}` must match `^[a-zA-Z0-9_\-]+$` and be at most 128 characters.

## 2. Adversarial Payloads ("Dirty Dozen")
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
11. **Score Tampering Update**: Attempting `updateDoc` to lower `elapsedMs` on an existing entry -> `PERMISSION_DENIED`.
12. **Private Collection Scraping**: Attempting `get` or `list` on `/users/other` or `/test/connection` -> `PERMISSION_DENIED`.
