# Security Specification — Jarvis Social AI V5.0 Auth & User Profiles

## 1. Data Invariants
1. **Strict Owner Isolation (PII Protection)**: `/users/{userId}` stores email PII and may ONLY be read (`get`), created, updated, or deleted by the authenticated owner whose `request.auth.uid == userId` and whose email is verified (`request.auth.token.email_verified == true`). Blanket `list` queries on `/users` are permanently denied.
2. **Identity Integrity**: `incoming().uid` must strictly equal `request.auth.uid` and the path `{userId}`, and `uid` is immutable after creation.
3. **No Shadow Fields or Self-Assigned Roles**: `create` enforces `hasAll` + `hasOnly` against the exact `UserProfile` schema; `update` enforces `affectedKeys().hasOnly(['displayName', 'photoURL', 'updatedAt'])`. Fields like `role` or `isAdmin` are strictly rejected.
4. **Temporal Integrity**: `createdAt` on create and `updatedAt` on create/update must equal `request.time`. `createdAt` is immutable on update.
5. **Path & Size Hardening**: `{userId}` must match `isValidId(userId)` (`<= 128` chars, `^[a-zA-Z0-9_\-]+$`); all strings enforce explicit `.size()` bounds.

## 2. "Dirty Dozen" Adversarial Payloads (All Must Yield PERMISSION_DENIED)
1. **Unauthenticated Read**: `get /users/user_abc` with `auth = null`.
2. **Cross-User PII Read**: `get /users/victim_uid` signed in as `attacker_uid`.
3. **Collection Enumeration**: `list /users` signed in as any user.
4. **Unverified Email Write**: `create /users/u1` where `auth.token.email_verified == false`.
5. **Identity Spoofing on Create**: `create /users/u1` with `uid: "victim_uid"` while signed in as `u1`.
6. **Shadow Field Injection (Role Escalation)**: `create /users/u1` including `role: "admin"` or `isAdmin: true`.
7. **Shadow Update Injection**: `update /users/u1` adding `isVerified: true`.
8. **Immutable Field Tampering (`createdAt`)**: `update /users/u1` changing `createdAt`.
9. **Immutable Field Tampering (`uid` / `email`)**: `update /users/u1` modifying `uid` or `email`.
10. **Client-Forged Timestamp**: `create /users/u1` where `createdAt` != `request.time`.
11. **Value Poisoning (Oversized String)**: `update /users/u1` with 2000-char `displayName` or `photoURL` > 512 chars.
12. **ID Poisoning**: `create /users/bad$id..with..spaces` violating `^[a-zA-Z0-9_\-]+$`.
