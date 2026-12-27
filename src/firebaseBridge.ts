import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  updateProfile,
  updatePassword,
  sendEmailVerification,
  onAuthStateChanged,
  signOut,
  type User,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDoc,
  getDocFromServer,
  setDoc,
  updateDoc,
  collection,
  query,
  where,
  limit,
  onSnapshot,
  serverTimestamp,
  writeBatch,
  increment,
  type Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';

export const ADMIN_EMAIL = 'wahochono1@gmail.com';
const DEFAULT_WALLET = '0xafb27e126499973c1f3cc916155908ab5d3a46e6';
const DEFAULT_AVATAR = '/src/assets/images/hw_xps_1798293445210.jpg';

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
// CRITICAL: Always pass firestoreDatabaseId explicitly
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null,
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}

if (typeof window !== 'undefined') {
  void testConnection();
}

export interface BridgeSnapshot {
  authReady: boolean;
  isSignedIn: boolean;
  isAdmin: boolean;
  emailVerified: boolean;
  uid: string | null;
  email: string | null;
  profile: Record<string, unknown> | null;
  plans: Record<string, unknown>[];
  transactions: Record<string, unknown>[];
  deposits: Record<string, unknown>[];
  withdrawals: Record<string, unknown>[];
  allUsers: Record<string, unknown>[];
  settings: {
    walletAddress: string;
    minWithdraw: number;
    maxWithdraw: number;
  };
}

declare global {
  interface Window {
    fbBridge?: typeof bridge;
    onFirebaseSync?: (snapshot: BridgeSnapshot) => void;
  }
}

const safeId = (prefix: string) =>
  `${prefix}-${Date.now().toString(36)}-${Math.floor(1000 + Math.random() * 8999)}`;

const sanitizeUsername = (name: string) => {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 20);
  const suf = String(Math.floor(100 + Math.random() * 899));
  const out = `${base || 'member'}_${suf}`;
  return out.length >= 3 ? out.slice(0, 30) : `user_${suf}`;
};

const formatDateLabel = () =>
  new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

const getTodayIstKey = () => {
  const ist = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

const checkIsAdmin = (user: User | null) =>
  Boolean(user && user.emailVerified && user.email?.toLowerCase() === ADMIN_EMAIL);

const sortByCreatedDesc = (items: Record<string, unknown>[]) =>
  [...items].sort((a, b) => {
    const at = (a.createdAt as { toMillis?: () => number } | undefined)?.toMillis?.() ?? 0;
    const bt = (b.createdAt as { toMillis?: () => number } | undefined)?.toMillis?.() ?? 0;
    return bt - at;
  });

let currentUser: User | null = null;
let unsubs: Unsubscribe[] = [];

const snapState: BridgeSnapshot = {
  authReady: false,
  isSignedIn: false,
  isAdmin: false,
  emailVerified: false,
  uid: null,
  email: null,
  profile: null,
  plans: [],
  transactions: [],
  deposits: [],
  withdrawals: [],
  allUsers: [],
  settings: {
    walletAddress: DEFAULT_WALLET,
    minWithdraw: 15,
    maxWithdraw: 99999,
  },
};

function emitSync() {
  if (typeof window !== 'undefined' && typeof window.onFirebaseSync === 'function') {
    window.onFirebaseSync({
      ...snapState,
      plans: [...snapState.plans],
      transactions: [...snapState.transactions],
      deposits: [...snapState.deposits],
      withdrawals: [...snapState.withdrawals],
      allUsers: [...snapState.allUsers],
      settings: { ...snapState.settings },
    });
  }
}

function clearListeners() {
  unsubs.forEach((fn) => fn());
  unsubs = [];
}

let pendingSignupMeta: { displayName?: string; username?: string; referredBy?: string } | null = null;

function formatAuthError(err: unknown): string {
  const code = (err as { code?: string } | null)?.code || '';
  switch (code) {
    case 'auth/email-already-in-use':
      return 'This email is already registered. Please switch to Log In.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/weak-password':
      return 'Password must be at least 6 characters long.';
    case 'auth/user-not-found':
    case 'auth/wrong-password':
    case 'auth/invalid-credential':
      return 'Invalid email or password.';
    case 'auth/too-many-requests':
      return 'Too many attempts. Please wait a minute and try again.';
    case 'auth/operation-not-allowed':
      return 'Email/Password sign-up is not enabled yet in Firebase Console → Authentication → Sign-in method.';
    case 'auth/requires-recent-login':
      return 'For security, please log out and log in again before changing your password.';
    default:
      return err instanceof Error ? err.message : 'Authentication failed. Please try again.';
  }
}

export const OWNER_REFERRAL_CODES = ['wahochono', 'wahochono1', 'dell', 'dell_official'];

const normalizeSlug = (val: string) =>
  String(val || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '');

async function isReferralCodeValid(rawCode: string): Promise<boolean> {
  const norm = normalizeSlug(rawCode);
  if (norm.length < 3 || norm.length > 30) return false;
  if (OWNER_REFERRAL_CODES.includes(norm)) return true;
  try {
    const snap = await getDoc(doc(db, 'referrals', norm));
    return snap.exists();
  } catch {
    return false;
  }
}

async function isUsernameAvailable(rawUsername: string): Promise<boolean> {
  const norm = normalizeSlug(rawUsername);
  if (norm.length < 3 || norm.length > 30) return false;
  try {
    const snap = await getDoc(doc(db, 'loginIndex', norm));
    return !snap.exists();
  } catch {
    return true;
  }
}

const ensureDocInFlight = new Map<string, Promise<void>>();

async function ensureUserDoc(
  user: User,
  extraMeta?: { username?: string; displayName?: string; referredBy?: string },
) {
  const existingPromise = ensureDocInFlight.get(user.uid);
  if (existingPromise) return existingPromise;

  const task = (async () => {
    const path = `users/${user.uid}`;
    const ref = doc(db, 'users', user.uid);
    try {
      const existing = await getDoc(ref);
      const userEmail = (user.email || '').trim().toLowerCase().slice(0, 200);
      if (!existing.exists()) {
        const rawCustomUser = normalizeSlug(extraMeta?.username || '');
        const username =
          rawCustomUser.length >= 3
            ? rawCustomUser.slice(0, 30)
            : sanitizeUsername(extraMeta?.displayName || user.displayName || userEmail.split('@')[0] || 'member');
        const displayName = (extraMeta?.displayName || username).trim().slice(0, 80);
        const referredBy = normalizeSlug(extraMeta?.referredBy || '').slice(0, 40);

        const batch = writeBatch(db);
        batch.set(ref, {
          uid: user.uid,
          email: userEmail,
          displayName,
          username,
          userIdCode: `DELL-${Math.floor(100000 + Math.random() * 899999)}`,
          avatar: (user.photoURL || DEFAULT_AVATAR).slice(0, 400),
          walletAddress: '',
          balance: 0,
          claimableProfit: 0,
          withdrawableProfit: 0,
          planCounts: {},
          lastCycleKey: '',
          referredBy,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        const refDoc = await getDoc(doc(db, 'referrals', username)).catch(() => null);
        if (!refDoc || !refDoc.exists()) {
          batch.set(doc(db, 'referrals', username), {
            code: username,
            ownerUid: user.uid,
            createdAt: serverTimestamp(),
          });
        }
        const loginDoc = await getDoc(doc(db, 'loginIndex', username)).catch(() => null);
        if (!loginDoc || !loginDoc.exists()) {
          batch.set(doc(db, 'loginIndex', username), {
            username,
            ownerUid: user.uid,
            email: userEmail,
            createdAt: serverTimestamp(),
          });
        }
        await batch.commit();
      } else {
        // Backfill referral & loginIndex records for accounts created prior to index rules
        const data = existing.data();
        const curSlug = normalizeSlug(String(data.username || ''));
        if (curSlug.length >= 3 && curSlug.length <= 30) {
          const [refSnap, loginSnap] = await Promise.all([
            getDoc(doc(db, 'referrals', curSlug)).catch(() => null),
            getDoc(doc(db, 'loginIndex', curSlug)).catch(() => null),
          ]);
          const needsRef = refSnap && !refSnap.exists();
          const needsLogin = loginSnap && !loginSnap.exists() && Boolean(userEmail);
          if (needsRef || needsLogin) {
            const backfill = writeBatch(db);
            if (needsRef) {
              backfill.set(doc(db, 'referrals', curSlug), {
                code: curSlug,
                ownerUid: user.uid,
                createdAt: serverTimestamp(),
              });
            }
            if (needsLogin) {
              backfill.set(doc(db, 'loginIndex', curSlug), {
                username: curSlug,
                ownerUid: user.uid,
                email: userEmail,
                createdAt: serverTimestamp(),
              });
            }
            await backfill.commit().catch(() => undefined);
          }
        }
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    } finally {
      ensureDocInFlight.delete(user.uid);
    }
  })();

  ensureDocInFlight.set(user.uid, task);
  return task;
}

function attachUserListeners(user: User) {
  clearListeners();
  const uid = user.uid;
  const admin = checkIsAdmin(user);

  // 1. User profile
  unsubs.push(
    onSnapshot(
      doc(db, 'users', uid),
      (s) => {
        if (s.exists()) {
          snapState.profile = { ...s.data() };
          emitSync();
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, `users/${uid}`),
    ),
  );

  // 2. Owner-editable platform settings (read by signed-in users)
  unsubs.push(
    onSnapshot(
      doc(db, 'settings', 'app'),
      (s) => {
        if (s.exists()) {
          const d = s.data();
          snapState.settings = {
            walletAddress: typeof d.walletAddress === 'string' && d.walletAddress.trim() ? d.walletAddress.trim() : DEFAULT_WALLET,
            minWithdraw: Number(d.minWithdraw) >= 1 ? Number(d.minWithdraw) : 15,
            maxWithdraw: Number(d.maxWithdraw) >= 1 ? Number(d.maxWithdraw) : 99999,
          };
          emitSync();
        }
      },
      (err) => console.warn('Settings listener skipped:', err.message),
    ),
  );

  // 3. Active plans
  unsubs.push(
    onSnapshot(
      query(collection(db, 'users', uid, 'plans'), limit(50)),
      (qs) => {
        snapState.plans = sortByCreatedDesc(qs.docs.map((d) => ({ ...d.data(), id: d.id })));
        emitSync();
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `users/${uid}/plans`),
    ),
  );

  // 4. Transactions ledger
  unsubs.push(
    onSnapshot(
      query(collection(db, 'users', uid, 'transactions'), limit(100)),
      (qs) => {
        snapState.transactions = sortByCreatedDesc(qs.docs.map((d) => ({ ...d.data(), id: d.id })));
        emitSync();
      },
      (err) => handleFirestoreError(err, OperationType.LIST, `users/${uid}/transactions`),
    ),
  );

  // 5. Deposits (Admin sees ALL users; regular users see their own only)
  const depQuery = admin
    ? query(collection(db, 'deposits'), limit(100))
    : query(collection(db, 'deposits'), where('userId', '==', uid), limit(50));
  unsubs.push(
    onSnapshot(
      depQuery,
      (qs) => {
        snapState.deposits = sortByCreatedDesc(qs.docs.map((d) => ({ ...d.data(), id: d.id })));
        emitSync();
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'deposits'),
    ),
  );

  // 6. Withdrawals (Admin sees ALL users; regular users see their own only)
  const wdQuery = admin
    ? query(collection(db, 'withdrawals'), limit(100))
    : query(collection(db, 'withdrawals'), where('userId', '==', uid), limit(50));
  unsubs.push(
    onSnapshot(
      wdQuery,
      (qs) => {
        snapState.withdrawals = sortByCreatedDesc(qs.docs.map((d) => ({ ...d.data(), id: d.id })));
        emitSync();
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'withdrawals'),
    ),
  );

  // 7. Registered users list (Verified Admin ONLY)
  if (admin) {
    unsubs.push(
      onSnapshot(
        query(collection(db, 'users'), limit(100)),
        (qs) => {
          snapState.allUsers = sortByCreatedDesc(qs.docs.map((d) => ({ ...d.data(), id: d.id })));
          emitSync();
        },
        (err) => console.warn('Admin users listener skipped:', err.message),
      ),
    );
  } else {
    snapState.allUsers = [];
  }
}

onAuthStateChanged(auth, async (user) => {
  currentUser = user;
  snapState.authReady = true;
  if (!user) {
    clearListeners();
    snapState.isSignedIn = false;
    snapState.isAdmin = false;
    snapState.emailVerified = false;
    snapState.uid = null;
    snapState.email = null;
    snapState.profile = null;
    snapState.plans = [];
    snapState.transactions = [];
    snapState.deposits = [];
    snapState.withdrawals = [];
    snapState.allUsers = [];
    emitSync();
    return;
  }

  snapState.isSignedIn = true;
  snapState.isAdmin = checkIsAdmin(user);
  snapState.emailVerified = Boolean(user.emailVerified);
  snapState.uid = user.uid;
  snapState.email = user.email;
  emitSync();

  try {
    const meta = pendingSignupMeta;
    pendingSignupMeta = null;
    await ensureUserDoc(user, meta || undefined);
    attachUserListeners(user);
  } catch (err) {
    console.error('Firebase boot error:', err);
  }
});

const requireUser = () => {
  if (!currentUser) throw new Error('Please sign up or log in first.');
  return currentUser;
};

const bridge = {
  ADMIN_EMAIL,
  OWNER_REFERRAL_CODES,
  getSnapshot: () => ({ ...snapState }),
  checkReferralValid: isReferralCodeValid,
  checkUsernameAvailable: isUsernameAvailable,

  async signUpWithEmail(payload: {
    username: string;
    email: string;
    password: string;
    referralCode: string;
  }) {
    const cleanUser = normalizeSlug(payload.username);
    const cleanEmail = String(payload.email || '').trim().toLowerCase();
    const cleanPass = String(payload.password || '');
    const cleanRef = normalizeSlug(payload.referralCode);

    if (cleanUser.length < 3 || cleanUser.length > 30) {
      throw new Error('Username must be 3–30 characters (letters, numbers, underscore only).');
    }
    if (!cleanEmail || !cleanEmail.includes('@')) {
      throw new Error('Please enter a valid email address.');
    }
    if (cleanPass.length < 6) {
      throw new Error('Password must be at least 6 characters.');
    }
    if (!cleanRef) {
      throw new Error('A valid referral code is required to sign up.');
    }

    const refOk = await isReferralCodeValid(cleanRef);
    if (!refOk) {
      throw new Error('Invalid referral code. Please enter a valid invite code from an active member.');
    }

    const userFree = await isUsernameAvailable(cleanUser);
    if (!userFree) {
      throw new Error('This username is already taken. Please choose another username.');
    }

    pendingSignupMeta = { username: cleanUser, displayName: cleanUser, referredBy: cleanRef };
    try {
      const res = await createUserWithEmailAndPassword(auth, cleanEmail, cleanPass);
      await updateProfile(res.user, { displayName: cleanUser }).catch(() => undefined);
      await ensureUserDoc(res.user, { username: cleanUser, displayName: cleanUser, referredBy: cleanRef });
      attachUserListeners(res.user);
      return res.user;
    } catch (err) {
      pendingSignupMeta = null;
      throw new Error(formatAuthError(err));
    }
  },

  async signInWithIdentifier(payload: { identifier: string; password: string }) {
    const rawId = String(payload.identifier || '').trim();
    const cleanPass = String(payload.password || '');
    if (!rawId || !cleanPass) throw new Error('Enter your username or email and password.');

    let resolvedEmail = rawId.toLowerCase();
    if (!rawId.includes('@')) {
      const normUser = normalizeSlug(rawId);
      if (normUser.length < 3) throw new Error('Invalid username or password.');
      try {
        const idxSnap = await getDoc(doc(db, 'loginIndex', normUser));
        if (!idxSnap.exists() || !idxSnap.data()?.email) {
          throw new Error('Invalid username or password.');
        }
        resolvedEmail = String(idxSnap.data().email).trim().toLowerCase();
      } catch (err) {
        if (err instanceof Error && err.message === 'Invalid username or password.') throw err;
        throw new Error('Invalid username or password.');
      }
    }

    try {
      const res = await signInWithEmailAndPassword(auth, resolvedEmail, cleanPass);
      return res.user;
    } catch (err) {
      throw new Error(formatAuthError(err));
    }
  },

  async signInWithEmail(payload: { email: string; password: string }) {
    return bridge.signInWithIdentifier({ identifier: payload.email, password: payload.password });
  },

  async changePassword(newPassword: string) {
    const user = requireUser();
    if (!newPassword || newPassword.length < 6) {
      throw new Error('New password must be at least 6 characters.');
    }
    try {
      await updatePassword(user, newPassword);
    } catch (err) {
      throw new Error(formatAuthError(err));
    }
  },

  async sendVerificationEmail() {
    const user = requireUser();
    try {
      await sendEmailVerification(user);
    } catch (err) {
      throw new Error(formatAuthError(err));
    }
  },

  async refreshAuthState() {
    const user = requireUser();
    await user.reload();
    if (user.emailVerified) {
      await user.getIdToken(true);
    }
    snapState.emailVerified = Boolean(user.emailVerified);
    snapState.isAdmin = checkIsAdmin(user);
    attachUserListeners(user);
    emitSync();
    return snapState.emailVerified;
  },

  async logOut() {
    clearListeners();
    await signOut(auth);
  },

  async saveProfile(payload: {
    displayName?: string;
    username?: string;
    avatar?: string;
    walletAddress?: string;
  }) {
    const user = requireUser();
    const cur = snapState.profile || {};
    const prevUserSlug = normalizeSlug(String(cur.username || ''));
    const rawUser = normalizeSlug(String(payload.username ?? cur.username ?? 'member'));
    const cleanUser = rawUser.length >= 3 ? rawUser.slice(0, 30) : prevUserSlug || 'member';
    const cleanName = String(payload.displayName ?? cur.displayName ?? cleanUser).trim().slice(0, 80) || cleanUser;
    const cleanAvatar = String(payload.avatar ?? cur.avatar ?? DEFAULT_AVATAR).trim().slice(0, 400) || DEFAULT_AVATAR;
    const savedWallet = String(cur.walletAddress || '').trim();
    const cleanWallet = (savedWallet || String(payload.walletAddress ?? '')).trim().slice(0, 120);
    const path = `users/${user.uid}`;

    try {
      if (cleanUser !== prevUserSlug) {
        const free = await isUsernameAvailable(cleanUser);
        if (!free) {
          throw new Error('That username is already taken. Choose a different one.');
        }
        const batch = writeBatch(db);
        batch.update(doc(db, 'users', user.uid), {
          displayName: cleanName,
          username: cleanUser,
          avatar: cleanAvatar,
          walletAddress: cleanWallet,
          updatedAt: serverTimestamp(),
        });
        const refDoc = await getDoc(doc(db, 'referrals', cleanUser)).catch(() => null);
        if (!refDoc || !refDoc.exists()) {
          batch.set(doc(db, 'referrals', cleanUser), {
            code: cleanUser,
            ownerUid: user.uid,
            createdAt: serverTimestamp(),
          });
        }
        batch.set(doc(db, 'loginIndex', cleanUser), {
          username: cleanUser,
          ownerUid: user.uid,
          email: (user.email || '').trim().toLowerCase().slice(0, 200),
          createdAt: serverTimestamp(),
        });
        await batch.commit();
      } else {
        await updateDoc(doc(db, 'users', user.uid), {
          displayName: cleanName,
          username: cleanUser,
          avatar: cleanAvatar,
          walletAddress: cleanWallet,
          updatedAt: serverTimestamp(),
        });
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('already taken')) throw err;
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  },

  async submitDeposit(payload: {
    amount: number;
    planId: string;
    purpose: string;
    walletUsed: string;
    reviewEndsAt: number;
  }) {
    const user = requireUser();
    const prof = snapState.profile || {};
    const depId = safeId('DEP');
    const dateLabel = formatDateLabel();
    const batch = writeBatch(db);
    try {
      batch.set(doc(db, 'deposits', depId), {
        id: depId,
        userId: user.uid,
        userEmail: (user.email || '').slice(0, 200),
        userName: String(prof.displayName || user.displayName || 'Member').slice(0, 80),
        userIdCode: String(prof.userIdCode || 'DELL-000000').slice(0, 30),
        amount: Number(payload.amount),
        planId: String(payload.planId || '').slice(0, 40),
        purpose: String(payload.purpose || 'Wallet Balance Recharge').slice(0, 120),
        walletUsed: String(payload.walletUsed || snapState.settings.walletAddress).slice(0, 120),
        reviewEndsAt: Number(payload.reviewEndsAt),
        status: 'pending',
        createdAtLabel: dateLabel,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, 'users', user.uid, 'transactions', depId), {
        id: depId,
        userId: user.uid,
        type: 'Deposit (BEP20)',
        category: 'deposit',
        amount: `+$${Number(payload.amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
        date: dateLabel,
        status: 'Pending',
        network: 'BEP20',
        note: `${String(payload.purpose || 'Wallet Recharge').slice(0, 100)} · Awaiting admin approval`,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
      return depId;
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `deposits/${depId}`);
    }
  },

  async submitWithdrawal(payload: {
    amount: number;
    destinationWallet: string;
    note: string;
  }) {
    const user = requireUser();
    const prof = snapState.profile || {};
    const wdId = safeId('WD');
    const dateLabel = formatDateLabel();
    const curBal = Number(prof.balance || 0);
    const curWithdrawable = Number(prof.withdrawableProfit || 0);
    const amt = Number(payload.amount);
    if (amt < snapState.settings.minWithdraw) {
      throw new Error(`Minimum withdrawal is $${snapState.settings.minWithdraw.toLocaleString('en-US')}.`);
    }
    if (amt > snapState.settings.maxWithdraw) {
      throw new Error(`Maximum withdrawal is $${snapState.settings.maxWithdraw.toLocaleString('en-US')}.`);
    }
    if (amt > curBal) throw new Error('Insufficient balance for this withdrawal.');
    if (amt > curWithdrawable) {
      throw new Error(
        `Insufficient withdrawable profit ($${curWithdrawable.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}). Deposited funds must be used to purchase a plan — only earned profit can be withdrawn.`,
      );
    }
    const nextBal = Math.max(0, Number((curBal - amt).toFixed(2)));
    const nextWithdrawable = Math.max(0, Number((curWithdrawable - amt).toFixed(2)));
    const savedWallet = String(prof.walletAddress || '').trim();
    const dest = (savedWallet || String(payload.destinationWallet || '')).trim().slice(0, 120);
    if (dest.length < 10) throw new Error('Enter a valid BEP20 (0x...) receiving address.');
    const note = String(payload.note || 'BEP20 withdrawal request').trim().slice(0, 200);
    const batch = writeBatch(db);
    try {
      const userUpdate: Record<string, unknown> = {
        balance: nextBal,
        withdrawableProfit: nextWithdrawable,
        updatedAt: serverTimestamp(),
      };
      if (!savedWallet && dest) {
        userUpdate.walletAddress = dest;
      }
      batch.update(doc(db, 'users', user.uid), userUpdate);
      batch.set(doc(db, 'withdrawals', wdId), {
        id: wdId,
        userId: user.uid,
        userEmail: (user.email || '').slice(0, 200),
        userName: String(prof.displayName || user.displayName || 'Member').slice(0, 80),
        userIdCode: String(prof.userIdCode || 'DELL-000000').slice(0, 30),
        amount: amt,
        destinationWallet: dest,
        note,
        status: 'pending',
        createdAtLabel: dateLabel,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, 'users', user.uid, 'transactions', wdId), {
        id: wdId,
        userId: user.uid,
        type: 'Withdraw (BEP20)',
        category: 'withdraw',
        amount: `-$${amt.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
        date: dateLabel,
        status: 'Pending',
        network: 'BEP20',
        note: `To ${dest.slice(0, 10)}...${dest.slice(-6)} · ${note}`.slice(0, 240),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
      return wdId;
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `withdrawals/${wdId}`);
    }
  },

  async purchasePlanFromBalance(payload: {
    planId: string;
    vip: string;
    title: string;
    priceNum: number;
    dailyProfit: number;
    durationDays: number;
    cycleKey: string;
  }) {
    const user = requireUser();
    const prof = snapState.profile || {};
    const curBal = Number(prof.balance || 0);
    const curWithdrawable = Number(prof.withdrawableProfit || 0);
    if (curBal < payload.priceNum) throw new Error('Insufficient balance.');
    const nextBal = Math.max(0, Number((curBal - payload.priceNum).toFixed(2)));
    const nextWithdrawable = Math.min(curWithdrawable, nextBal);
    const curCounts = { ...((prof.planCounts as Record<string, number>) || {}) };
    curCounts[payload.planId] = Number(curCounts[payload.planId] || 0) + 1;
    const instId = safeId('PLN');
    const txId = safeId('TXP');
    const dateLabel = formatDateLabel();
    const batch = writeBatch(db);
    try {
      batch.update(doc(db, 'users', user.uid), {
        balance: nextBal,
        withdrawableProfit: nextWithdrawable,
        planCounts: curCounts,
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, 'users', user.uid, 'plans', instId), {
        id: instId,
        userId: user.uid,
        planId: payload.planId,
        vip: payload.vip,
        title: payload.title.slice(0, 80),
        priceNum: Number(payload.priceNum),
        dailyProfit: Number(payload.dailyProfit),
        durationDays: Number(payload.durationDays),
        daysSettled: 0,
        lastSettledCycle: '',
        status: 'active',
        sourceLabel: 'Balance Purchase',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, 'users', user.uid, 'transactions', txId), {
        id: txId,
        userId: user.uid,
        type: `${payload.vip} Activated`,
        category: 'plan',
        amount: `-$${payload.priceNum.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
        date: dateLabel,
        status: 'Active',
        network: 'BEP20',
        note: `${payload.title} · Profit starts on next 6 PM IST cycle`,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
      return instId;
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `users/${user.uid}/plans/${instId}`);
    }
  },

  async claimProfit() {
    const user = requireUser();
    const prof = snapState.profile || {};
    const claimable = Number(prof.claimableProfit || 0);
    if (claimable <= 0) return 0;
    const curBal = Number(prof.balance || 0);
    const curWithdrawable = Number(prof.withdrawableProfit || 0);
    const nextBal = Number((curBal + claimable).toFixed(2));
    const nextWithdrawable = Number((curWithdrawable + claimable).toFixed(2));
    const txId = safeId('CLM');
    const dateLabel = formatDateLabel();
    const batch = writeBatch(db);
    try {
      batch.update(doc(db, 'users', user.uid), {
        balance: nextBal,
        claimableProfit: 0,
        withdrawableProfit: nextWithdrawable,
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, 'users', user.uid, 'transactions', txId), {
        id: txId,
        userId: user.uid,
        type: 'Profit Claimed',
        category: 'profit',
        amount: `+$${claimable.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
        date: dateLabel,
        status: 'Claimed',
        network: 'Internal',
        note: 'Transferred from Claimable Profit to Main Balance',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
      return claimable;
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `users/${user.uid}`);
    }
  },

  async settleDailyCycle() {
    const user = requireUser();
    const prof = snapState.profile || {};
    const cycleKey = getTodayIstKey();
    if (prof.lastCycleKey === cycleKey) return 0;
    let totalAdded = 0;
    const updates: { id: string; nextDays: number; done: boolean }[] = [];
    for (const p of snapState.plans) {
      const settled = Number(p.daysSettled || 0);
      const dur = Number(p.durationDays || 90);
      if (p.status === 'completed' || settled >= dur || p.lastSettledCycle === cycleKey) continue;
      totalAdded += Number(p.dailyProfit || 0);
      const nextDays = settled + 1;
      updates.push({ id: String(p.id), nextDays, done: nextDays >= dur });
    }
    if (totalAdded <= 0 || updates.length === 0) return 0;
    totalAdded = Number(totalAdded.toFixed(2));
    const nextClaimable = Number((Number(prof.claimableProfit || 0) + totalAdded).toFixed(2));
    const txId = safeId('CYC');
    const batch = writeBatch(db);
    try {
      batch.update(doc(db, 'users', user.uid), {
        claimableProfit: nextClaimable,
        lastCycleKey: cycleKey,
        updatedAt: serverTimestamp(),
      });
      for (const u of updates) {
        batch.update(doc(db, 'users', user.uid, 'plans', u.id), {
          daysSettled: u.nextDays,
          lastSettledCycle: cycleKey,
          status: u.done ? 'completed' : 'active',
          updatedAt: serverTimestamp(),
        });
      }
      batch.set(doc(db, 'users', user.uid, 'transactions', txId), {
        id: txId,
        userId: user.uid,
        type: '6 PM IST Daily Profit',
        category: 'profit',
        amount: `+$${totalAdded.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
        date: formatDateLabel(),
        status: 'Claimable',
        network: 'Internal',
        note: `Settled ${updates.length} active plan(s) for ${cycleKey}`,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
      return totalAdded;
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `users/${user.uid}`);
    }
  },

  // ----------------------------- ADMIN ONLY -------------------------------
  async adminApproveDeposit(
    dep: Record<string, unknown>,
    linkedPlan?: {
      id: string;
      vip: string;
      title: string;
      priceNum: number;
      dailyProfit: number;
      durationDays: number;
    } | null,
  ) {
    if (!snapState.isAdmin) throw new Error('Admin access required.');
    const depId = String(dep.id);
    const targetUid = String(dep.userId);
    const amount = Number(dep.amount || 0);
    const batch = writeBatch(db);
    try {
      batch.update(doc(db, 'deposits', depId), {
        status: 'approved',
        updatedAt: serverTimestamp(),
      });
      batch.update(doc(db, 'users', targetUid, 'transactions', depId), {
        status: 'Approved',
        note: linkedPlan ? `Approved · ${linkedPlan.vip} activated` : 'Approved · Credited to balance',
        updatedAt: serverTimestamp(),
      });

      if (linkedPlan) {
        const userDocSnap = await getDoc(doc(db, 'users', targetUid));
        const curData = userDocSnap.exists() ? userDocSnap.data() : {};
        const curCounts = { ...((curData.planCounts as Record<string, number>) || {}) };
        curCounts[linkedPlan.id] = Number(curCounts[linkedPlan.id] || 0) + 1;
        const instId = safeId('PLN');
        const cycleKey = getTodayIstKey();
        batch.update(doc(db, 'users', targetUid), {
          planCounts: curCounts,
          claimableProfit: increment(linkedPlan.dailyProfit),
          updatedAt: serverTimestamp(),
        });
        batch.set(doc(db, 'users', targetUid, 'plans', instId), {
          id: instId,
          userId: targetUid,
          planId: linkedPlan.id,
          vip: linkedPlan.vip,
          title: linkedPlan.title.slice(0, 80),
          priceNum: linkedPlan.priceNum,
          dailyProfit: linkedPlan.dailyProfit,
          durationDays: linkedPlan.durationDays,
          daysSettled: 1,
          lastSettledCycle: cycleKey,
          status: 'active',
          sourceLabel: 'BEP20 Approved',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.update(doc(db, 'users', targetUid), {
          balance: increment(amount),
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `deposits/${depId}`);
    }
  },

  async adminRejectDeposit(dep: Record<string, unknown>) {
    if (!snapState.isAdmin) throw new Error('Admin access required.');
    const depId = String(dep.id);
    const targetUid = String(dep.userId);
    const batch = writeBatch(db);
    try {
      batch.update(doc(db, 'deposits', depId), {
        status: 'rejected',
        updatedAt: serverTimestamp(),
      });
      batch.update(doc(db, 'users', targetUid, 'transactions', depId), {
        status: 'Rejected',
        note: 'Deposit request rejected by admin',
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `deposits/${depId}`);
    }
  },

  async adminApproveWithdraw(wd: Record<string, unknown>) {
    if (!snapState.isAdmin) throw new Error('Admin access required.');
    const wdId = String(wd.id);
    const targetUid = String(wd.userId);
    const batch = writeBatch(db);
    try {
      batch.update(doc(db, 'withdrawals', wdId), {
        status: 'paid',
        updatedAt: serverTimestamp(),
      });
      batch.update(doc(db, 'users', targetUid, 'transactions', wdId), {
        status: 'Paid',
        note: 'Paid via BEP20 by admin',
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `withdrawals/${wdId}`);
    }
  },

  async adminRejectWithdraw(wd: Record<string, unknown>) {
    if (!snapState.isAdmin) throw new Error('Admin access required.');
    const wdId = String(wd.id);
    const targetUid = String(wd.userId);
    const amount = Number(wd.amount || 0);
    const rfId = safeId('RF');
    const batch = writeBatch(db);
    try {
      batch.update(doc(db, 'withdrawals', wdId), {
        status: 'rejected',
        updatedAt: serverTimestamp(),
      });
      batch.update(doc(db, 'users', targetUid, 'transactions', wdId), {
        status: 'Rejected',
        note: 'Withdrawal rejected & refunded',
        updatedAt: serverTimestamp(),
      });
      batch.update(doc(db, 'users', targetUid), {
        balance: increment(amount),
        withdrawableProfit: increment(amount),
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, 'users', targetUid, 'transactions', rfId), {
        id: rfId,
        userId: targetUid,
        type: 'Withdraw Refund',
        category: 'withdraw',
        amount: `+$${amount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
        date: formatDateLabel(),
        status: 'Refunded',
        network: 'BEP20',
        note: `Refunded rejected request ${wdId}`,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `withdrawals/${wdId}`);
    }
  },

  async adminUpdateSettings(payload: {
    walletAddress: string;
    minWithdraw: number;
    maxWithdraw: number;
  }) {
    if (!snapState.isAdmin) throw new Error('Admin access required.');
    try {
      await setDoc(doc(db, 'settings', 'app'), {
        walletAddress: payload.walletAddress.trim().slice(0, 120),
        minWithdraw: Number(payload.minWithdraw),
        maxWithdraw: Number(payload.maxWithdraw),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'settings/app');
    }
  },

  async adminSetOwnBalance(amount: number) {
    if (!snapState.isAdmin) throw new Error('Admin access required.');
    const user = requireUser();
    const cleanAmount = Number(amount);
    if (!Number.isFinite(cleanAmount) || cleanAmount < 0 || cleanAmount > 100000000) {
      throw new Error('Balance must be between $0 and $100,000,000.');
    }
    try {
      await updateDoc(doc(db, 'users', user.uid), {
        balance: Number(cleanAmount.toFixed(2)),
        withdrawableProfit: Number(cleanAmount.toFixed(2)),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${user.uid}`);
    }
  },
};

if (typeof window !== 'undefined') {
  window.fbBridge = bridge;
}

export default bridge;
