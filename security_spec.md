# Security Specification — Dell Investment Firestore Rules

## 1. Data Invariants
- Every user document `/users/{userId}` can only be read or created by its verified owner (`request.auth.uid == userId`) or the verified Admin (`wahochono1@gmail.com` with `email_verified == true` or registered in `/admins/{uid}`).
- On registration (`/users/{userId}` create), `balance == 0`, `claimableProfit == 0`, and `planCounts == {}` are strictly enforced so users cannot mint funds.
- Users cannot directly increase `balance` outside of a profit-conserving claim (`incoming.balance + incoming.claimableProfit == existing.balance + existing.claimableProfit`).
- Deposit requests (`/deposits/{depositId}`) MUST be created with `status == 'pending'`, `userId == request.auth.uid`, and `amount >= 1`. Only the Admin can update a deposit request to `'approved'` or `'rejected'`.
- Withdrawal requests (`/withdrawals/{withdrawalId}`) MUST be created with `status == 'pending'`, `userId == request.auth.uid`, `amount >= 15 && amount <= 2500`, and a valid `destinationWallet` (`size() >= 10 && size() <= 120`). Only the Admin can update a withdrawal request to `'paid'` or `'rejected'`.
- Terminal states (`approved`, `paid`, `rejected`, `completed`) cannot be mutated by non-admin users.
- `/admins/{adminUid}` is strictly read-only from clients (`allow write: if false`).
- `/settings/{settingId}` is writable only by verified Admin and readable only by signed-in users (prevents unauthenticated scraping of the deposit wallet address).

## 2. The "Dirty Dozen" Attack Payloads (All Must Return `PERMISSION_DENIED`)
1. **Self-Minted Balance on Signup**: `POST /users/{uid}` with `balance: 99999`.
2. **Shadow Field Injection on Profile Update**: `PATCH /users/{uid}` with `isAdmin: true` or `role: "admin"`.
3. **Unverified Admin Email Spoof**: Signed-in token `{ email: "wahochono1@gmail.com", email_verified: false }` trying to list `/deposits`.
4. **Cross-User PII Read**: User A calling `GET /users/{userB}` or `LIST /users`.
5. **Fake Approved Deposit**: User creating `/deposits/{id}` with `status: "approved"`.
6. **Self-Approve Pending Deposit**: User calling `UPDATE /deposits/{id}` changing `status: "approved"`.
7. **Out-of-Range Withdrawal**: User creating `/withdrawals/{id}` with `amount: 5` (below $15) or `amount: 5000` (above $2,500).
8. **Cross-User Withdrawal Scrape**: User A calling `LIST /withdrawals` without scoping to `userId == request.auth.uid`.
9. **Profit Minting on Claim**: User updating `/users/{uid}` where `incoming.balance + incoming.claimableProfit > existing.balance + existing.claimableProfit`.
10. **ID Poisoning Attack**: Document ID with spaces or length > 128 characters.
11. **Client Timestamp Forgery**: `createdAt` set to a fabricated client date instead of `request.time`.
12. **Privilege Escalation on `/admins`**: Non-admin calling `SET /admins/{uid}`.
