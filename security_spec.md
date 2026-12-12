# Nexus Firestore Security Specification (Phase 0)

## 1. Data Invariants
1. Every document in `/users/{userId}` and `/users/{userId}/private/{docId}` belongs strictly to the authenticated, email-verified user whose `request.auth.uid == userId`.
2. Every `/children/{childId}` document must have `parentId == request.auth.uid`, valid `age` (`3..17`), valid `os` (`android` | `ios`), valid time strings (`HH:MM`), and server timestamps.
3. Every subcollection document under `/children/{childId}/...` (`contacts`, `usage`, `hourly`, `events`, `reports`, `alerts`) must pass the Master Gate check confirming the parent `/children/{childId}` exists and has `parentId == request.auth.uid`, AND its own `parentId` matches `request.auth.uid`.
4. `list` queries on `/children` and subcollections must explicitly enforce `resource.data.parentId == request.auth.uid` on the rule side rather than trusting the client query.
5. `parentId`, `uid`, and `createdAt` are immutable after creation; `updatedAt` must equal `request.time`.
6. Unverified emails (`email_verified != true`) and unauthenticated requests are rejected on all reads and writes.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated read/write** on `/children/child1`: expected `PERMISSION_DENIED`.
2. **Unverified email write** (`email_verified: false`) creating `/children/child1`: expected `PERMISSION_DENIED`.
3. **Identity spoofing**: User A creates `/children/child1` with `parentId: "userB"`: expected `PERMISSION_DENIED`.
4. **Shadow field injection**: Creating `/children/child1` with an extra `"isAdmin": true` ghost field: expected `PERMISSION_DENIED`.
5. **PII blanket read**: User B attempts `get` on `/users/userA/private/info`: expected `PERMISSION_DENIED`.
6. **Unbounded query scraping**: User A attempts `list` on `/children` without `where('parentId', '==', uid)`: expected `PERMISSION_DENIED`.
7. **ID poisoning**: Creating `/children/invalid$id!..` with disallowed characters or >128 chars: expected `PERMISSION_DENIED`.
8. **Type / boundary poisoning**: Creating `/children/child1` with `age: 99` or `os: "windows"` or `name` > 60 chars: expected `PERMISSION_DENIED`.
9. **Immutable field tampering**: Parent updates `/children/child1` attempting to change `parentId` or `createdAt`: expected `PERMISSION_DENIED`.
10. **Client-forged timestamp**: Creating `/children/child1` with `createdAt` != `request.time`: expected `PERMISSION_DENIED`.
11. **Cross-tenant subcollection write**: User B attempts to create `/children/userA_child/contacts/c1` even with `parentId: "userB"`: expected `PERMISSION_DENIED` (Master Gate `get()` fails).
12. **Terminal state tampering on alerts**: Attempting to un-review a reviewed alert (`reviewed: 0` when `existing().reviewed == 1`) or modify immutable `level`/`title`: expected `PERMISSION_DENIED`.
