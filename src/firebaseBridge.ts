import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  updateProfile,
  updatePassword,
  EmailAuthProvider,
  reauthenticateWithCredential,
  sendEmailVerification,
  sendPasswordResetEmail,
  onAuthStateChanged,
  signOut,
  type User,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDoc,
  getDocs,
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
  teamNodes: Record<string, unknown>[];
  supportAlerts: Record<string, unknown>[];
  settings: {
    walletAddress: string;
    walletErc20: string;
    walletTrc20: string;
    walletBtc: string;
    minWithdraw: number;
    maxWithdraw: number;
    siteDomain: string;
    withdrawFeePct: number;
    withdrawEnabled: boolean;
    telegramUrl: string;
    whatsappUrl: string;
    youtubeUrl: string;
    xUrl: string;
    supportEmail: string;
    announcementEnabled: boolean;
    announcementTitle: string;
    announcementBody: string;
    customNotifId: string;
    customNotifTitle: string;
    customNotifBody: string;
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
  new Date()
    .toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    })
    .slice(0, 40);

const PKT_OFFSET_MS = 5 * 60 * 60 * 1000;
const getIstCycleKey = (nowUtc = Date.now()) => {
  const pktNow = new Date(nowUtc + PKT_OFFSET_MS);
  const todaySixPmUtc =
    Date.UTC(pktNow.getUTCFullYear(), pktNow.getUTCMonth(), pktNow.getUTCDate(), 18, 0, 0, 0) -
    PKT_OFFSET_MS;
  const cycleDate = nowUtc >= todaySixPmUtc ? pktNow : new Date(pktNow.getTime() - 86400000);
  const y = cycleDate.getUTCFullYear();
  const m = String(cycleDate.getUTCMonth() + 1).padStart(2, '0');
  const d = String(cycleDate.getUTCDate()).padStart(2, '0');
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

const DEFAULT_ANNOUNCEMENT_TITLE = 'Happy New Year 2027!';
const DEFAULT_ANNOUNCEMENT_BODY =
  'Wishing our entire Dell Tech community a prosperous New Year 2027! Keep your VIP hardware tiers active and claim daily 13:00 UTC rewards for strong growth all year long.';

const normalizeCycleCopy = (text: string): string =>
  text
    .replace(/\b6(?::00)?\s*PM\s*PKT\b/gi, '13:00 UTC')
    .replace(/\bPakistan\s+Standard\s+Time\s*\(UTC\+5(?::00)?\)/gi, 'UTC')
    .replace(/\bPakistan\s+time\b/gi, 'UTC');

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
  teamNodes: [],
  supportAlerts: [],
  settings: {
    walletAddress: DEFAULT_WALLET,
    walletErc20: '',
    walletTrc20: '',
    walletBtc: '',
    minWithdraw: 15,
    maxWithdraw: 99999,
    siteDomain: '',
    withdrawFeePct: 1,
    withdrawEnabled: true,
    telegramUrl: '',
    whatsappUrl: '',
    youtubeUrl: '',
    xUrl: '',
    supportEmail: 'support@delltech.live',
    announcementEnabled: true,
    announcementTitle: DEFAULT_ANNOUNCEMENT_TITLE,
    announcementBody: DEFAULT_ANNOUNCEMENT_BODY,
    customNotifId: '',
    customNotifTitle: '',
    customNotifBody: '',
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
      teamNodes: [...snapState.teamNodes],
      supportAlerts: [...snapState.supportAlerts],
      settings: { ...snapState.settings },
    });
  }
}

function clearListeners() {
  unsubs.forEach((fn) => fn());
  unsubs = [];
}

let pendingSignupMeta: { displayName?: string; username?: string; referredBy?: string; phoneKey?: string } | null = null;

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
// New Year 2027 Promo: 27% Level-1 referral reward (one-time on first approved deposit) through Jan 10, 2027 23:59 UTC
export const NEW_YEAR_REF_PROMO_END_MS = Date.UTC(2027, 0, 11, 0, 0, 0);
export const isNewYearRefPromoActive = (nowMs = Date.now()) => nowMs < NEW_YEAR_REF_PROMO_END_MS;
export const getCurrentL1RatePct = (nowMs = Date.now()) => (isNewYearRefPromoActive(nowMs) ? 27 : 15);

const clampTeamBalance = (val: unknown): number => {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Number(Math.min(100000000, n).toFixed(2));
};

async function syncTeamNodeSnapshot(uid: string, opts: { balance?: number; hasActivePlan?: boolean }) {
  if (!uid) return;
  try {
    const nodeRef = doc(db, 'teamNodes', uid);
    const nodeSnap = await getDoc(nodeRef);
    if (!nodeSnap.exists()) return;
    const nd = nodeSnap.data();
    await setDoc(nodeRef, {
      uid: nd.uid,
      username: nd.username,
      userIdCode: nd.userIdCode,
      referredBy: nd.referredBy,
      hasActivePlan: typeof opts.hasActivePlan === 'boolean' ? opts.hasActivePlan : Boolean(nd.hasActivePlan),
      balance: opts.balance !== undefined ? clampTeamBalance(opts.balance) : clampTeamBalance(nd.balance),
      joinedLabel: nd.joinedLabel,
      createdAt: nd.createdAt,
      updatedAt: serverTimestamp(),
    });
  } catch {
    // Non-blocking team node sync
  }
}

const normalizeSlug = (val: string) =>
  String(val || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_]/g, '');

const normalizeRefCode = (val: string) =>
  String(val || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_\-]/g, '');

const PLAN_SLOT_COOLDOWN_MS = 10 * 24 * 60 * 60 * 1000;
const PLAN_BASE_LIMITS: Record<string, number> = {
  'plan-vip-1': 1,
  'plan-vip-2': 2,
  'plan-vip-3': 3,
  'plan-vip-4': 4,
  'plan-vip-5': 5,
  'plan-vip-6': 6,
};

function toTimestampMs(val: unknown): number {
  if (!val) return 0;
  if (typeof val === 'number') return val;
  if (typeof (val as { toMillis?: () => number }).toMillis === 'function') {
    return (val as { toMillis: () => number }).toMillis();
  }
  const sec = (val as { seconds?: number }).seconds;
  return typeof sec === 'number' ? sec * 1000 : 0;
}

function formatRemainingDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(totalSec / 86400);
  const h = Math.floor((totalSec % 86400) / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return d > 0 ? `${d}d ${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(h)}:${pad(m)}:${pad(s)}`;
}

function checkPlanSlotCooldown(planId: string) {
  const baseLimit = PLAN_BASE_LIMITS[planId] || 1;
  const prof = snapState.profile || {};
  const counts = (prof.planCounts as Record<string, number>) || {};
  const matching = snapState.plans.filter((p) => String(p.planId) === planId);
  const count = Math.max(Number(counts[planId] || 0), matching.length);
  if (count < baseLimit) {
    return { allowed: true, count, currentLimit: baseLimit, unlockAtMs: 0, remainingMs: 0 };
  }
  let latestMs = 0;
  matching.forEach((p) => {
    const ms = toTimestampMs(p.createdAt) || toTimestampMs(p.updatedAt);
    if (ms > latestMs) latestMs = ms;
  });
  if (latestMs <= 0) {
    return { allowed: true, count, currentLimit: count + 1, unlockAtMs: 0, remainingMs: 0 };
  }
  const unlockAtMs = latestMs + PLAN_SLOT_COOLDOWN_MS;
  const remainingMs = Math.max(0, unlockAtMs - Date.now());
  if (remainingMs > 0) {
    return { allowed: false, count, currentLimit: count, unlockAtMs, remainingMs };
  }
  return { allowed: true, count, currentLimit: count + 1, unlockAtMs: 0, remainingMs: 0 };
}

async function isReferralCodeValid(rawCode: string): Promise<boolean> {
  const norm = normalizeRefCode(rawCode);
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
  extraMeta?: { username?: string; displayName?: string; referredBy?: string; phoneKey?: string },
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
        const referredBy = normalizeRefCode(extraMeta?.referredBy || '').slice(0, 40);
        const userIdCode = `DELL-${Math.floor(100000 + Math.random() * 899999)}`;
        const userIdRefSlug = normalizeRefCode(userIdCode);
        const joinedLabel = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

        const batch = writeBatch(db);
        batch.set(ref, {
          uid: user.uid,
          email: userEmail,
          displayName,
          username,
          userIdCode,
          avatar: (user.photoURL || DEFAULT_AVATAR).slice(0, 400),
          walletAddress: '',
          walletTrc20: '',
          walletErc20: '',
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
        const idRefDoc = await getDoc(doc(db, 'referrals', userIdRefSlug)).catch(() => null);
        if (!idRefDoc || !idRefDoc.exists()) {
          batch.set(doc(db, 'referrals', userIdRefSlug), {
            code: userIdRefSlug,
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
        const rawPhoneKey = normalizeSlug(extraMeta?.phoneKey || '');
        if (rawPhoneKey.startsWith('ph_') && rawPhoneKey.length >= 9 && rawPhoneKey.length <= 30) {
          const phoneDoc = await getDoc(doc(db, 'loginIndex', rawPhoneKey)).catch(() => null);
          if (!phoneDoc || !phoneDoc.exists()) {
            batch.set(doc(db, 'loginIndex', rawPhoneKey), {
              username: rawPhoneKey,
              ownerUid: user.uid,
              email: userEmail,
              createdAt: serverTimestamp(),
            });
          }
        }
        batch.set(doc(db, 'teamNodes', user.uid), {
          uid: user.uid,
          username,
          userIdCode,
          referredBy,
          hasActivePlan: false,
          balance: 0,
          joinedLabel,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        await batch.commit();
      } else {
        // Backfill referral (username + ID code), loginIndex, and teamNode records
        const data = existing.data();
        const curSlug = normalizeSlug(String(data.username || ''));
        const curIdCode = String(data.userIdCode || 'DELL-000000').slice(0, 30);
        const curIdSlug = normalizeRefCode(curIdCode);
        const curRefBy = normalizeRefCode(String(data.referredBy || '')).slice(0, 40);
        const curPlanCounts = (data.planCounts as Record<string, number>) || {};
        const hasPlan = Object.values(curPlanCounts).some((n) => Number(n) > 0);
        const joinedLabel =
          data.createdAt && typeof data.createdAt.toDate === 'function'
            ? data.createdAt.toDate().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
            : new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
        if (curSlug.length >= 3 && curSlug.length <= 30) {
          const [refSnap, idRefSnap, loginSnap, nodeSnap] = await Promise.all([
            getDoc(doc(db, 'referrals', curSlug)).catch(() => null),
            curIdSlug.length >= 3 ? getDoc(doc(db, 'referrals', curIdSlug)).catch(() => null) : Promise.resolve(null),
            getDoc(doc(db, 'loginIndex', curSlug)).catch(() => null),
            getDoc(doc(db, 'teamNodes', user.uid)).catch(() => null),
          ]);
          const curBal = clampTeamBalance(data.balance);
          const needsRef = refSnap && !refSnap.exists();
          const needsIdRef = idRefSnap && !idRefSnap.exists();
          const needsLogin = loginSnap && !loginSnap.exists() && Boolean(userEmail);
          const needsNode = nodeSnap && !nodeSnap.exists();
          const existingNodeData = nodeSnap && nodeSnap.exists() ? nodeSnap.data() : null;
          const needsNodeSync = Boolean(
            existingNodeData &&
              (existingNodeData.balance === undefined || Math.abs(Number(existingNodeData.balance || 0) - curBal) >= 0.01 || Boolean(existingNodeData.hasActivePlan) !== hasPlan),
          );
          if (needsRef || needsIdRef || needsLogin || needsNode) {
            const backfill = writeBatch(db);
            if (needsRef) {
              backfill.set(doc(db, 'referrals', curSlug), {
                code: curSlug,
                ownerUid: user.uid,
                createdAt: serverTimestamp(),
              });
            }
            if (needsIdRef) {
              backfill.set(doc(db, 'referrals', curIdSlug), {
                code: curIdSlug,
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
            if (needsNode) {
              backfill.set(doc(db, 'teamNodes', user.uid), {
                uid: user.uid,
                username: curSlug,
                userIdCode: curIdCode,
                referredBy: curRefBy,
                hasActivePlan: hasPlan,
                balance: curBal,
                joinedLabel,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
            }
            await backfill.commit().catch(() => undefined);
          } else if (needsNodeSync) {
            void syncTeamNodeSnapshot(user.uid, { balance: curBal, hasActivePlan: hasPlan });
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
            walletAddress: typeof d.walletAddress === 'string' ? d.walletAddress.trim() : DEFAULT_WALLET,
            walletErc20: typeof d.walletErc20 === 'string' ? d.walletErc20.trim() : '',
            walletTrc20: typeof d.walletTrc20 === 'string' ? d.walletTrc20.trim() : '',
            walletBtc: typeof d.walletBtc === 'string' ? d.walletBtc.trim() : '',
            minWithdraw: Number(d.minWithdraw) >= 1 ? Number(d.minWithdraw) : 15,
            maxWithdraw: Number(d.maxWithdraw) >= 1 ? Number(d.maxWithdraw) : 99999,
            siteDomain: typeof d.siteDomain === 'string' ? d.siteDomain.trim() : '',
            withdrawFeePct:
              d.withdrawFeePct !== undefined && Number.isFinite(Number(d.withdrawFeePct))
                ? Math.min(50, Math.max(0, Number(d.withdrawFeePct)))
                : 1,
            withdrawEnabled: typeof d.withdrawEnabled === 'boolean' ? d.withdrawEnabled : true,
            telegramUrl: typeof d.telegramUrl === 'string' ? d.telegramUrl.trim() : '',
            whatsappUrl: typeof d.whatsappUrl === 'string' ? d.whatsappUrl.trim() : '',
            youtubeUrl: typeof d.youtubeUrl === 'string' ? d.youtubeUrl.trim() : '',
            xUrl: typeof d.xUrl === 'string' ? d.xUrl.trim() : '',
            supportEmail: typeof d.supportEmail === 'string' && d.supportEmail.trim() ? d.supportEmail.trim() : 'support@delltech.live',
            announcementEnabled: typeof d.announcementEnabled === 'boolean' ? d.announcementEnabled : true,
            announcementTitle: typeof d.announcementTitle === 'string' && d.announcementTitle.trim() ? d.announcementTitle.trim() : DEFAULT_ANNOUNCEMENT_TITLE,
            announcementBody:
              typeof d.announcementBody === 'string' && d.announcementBody.trim()
                ? normalizeCycleCopy(d.announcementBody.trim())
                : DEFAULT_ANNOUNCEMENT_BODY,
            customNotifId: typeof d.customNotifId === 'string' ? d.customNotifId.trim() : '',
            customNotifTitle: typeof d.customNotifTitle === 'string' ? d.customNotifTitle.trim() : '',
            customNotifBody: typeof d.customNotifBody === 'string' ? normalizeCycleCopy(d.customNotifBody.trim()) : '',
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
    unsubs.push(
      onSnapshot(
        query(collection(db, 'supportAlerts'), limit(100)),
        (qs) => {
          snapState.supportAlerts = sortByCreatedDesc(qs.docs.map((d) => ({ ...d.data(), id: d.id })));
          emitSync();
        },
        (err) => console.warn('Admin supportAlerts listener skipped:', err.message),
      ),
    );
  } else {
    snapState.allUsers = [];
    snapState.supportAlerts = [];
  }

  // 8. Non-PII team referral nodes (for real L1/L2/L3 tree)
  unsubs.push(
    onSnapshot(
      query(collection(db, 'teamNodes'), limit(100)),
      (qs) => {
        snapState.teamNodes = sortByCreatedDesc(qs.docs.map((d) => ({ ...d.data(), id: d.id })));
        emitSync();
      },
      (err) => console.warn('Team nodes listener skipped:', err.message),
    ),
  );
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
    snapState.teamNodes = [];
    snapState.supportAlerts = [];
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
  NEW_YEAR_REF_PROMO_END_MS,
  isNewYearRefPromoActive,
  getCurrentL1RatePct,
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
    const cleanRef = normalizeRefCode(payload.referralCode);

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

  async signUpWithPhone(payload: {
    username: string;
    phoneKey: string;
    phoneDisplay: string;
    password: string;
    referralCode: string;
  }) {
    const cleanUser = normalizeSlug(payload.username);
    const cleanPhoneKey = normalizeSlug(payload.phoneKey);
    const cleanPass = String(payload.password || '');
    const cleanRef = normalizeRefCode(payload.referralCode);

    if (cleanUser.length < 3 || cleanUser.length > 30) {
      throw new Error('Username must be 3–30 characters (letters, numbers, underscore only).');
    }
    if (!cleanPhoneKey.startsWith('ph_') || cleanPhoneKey.length < 9 || cleanPhoneKey.length > 30) {
      throw new Error('Please enter a valid phone number for your selected country.');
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

    const phoneFree = await isUsernameAvailable(cleanPhoneKey);
    if (!phoneFree) {
      throw new Error('This phone number is already registered. Please log in instead.');
    }

    const synthEmail = `${cleanPhoneKey}@phone.dellinvestment.app`;
    pendingSignupMeta = {
      username: cleanUser,
      displayName: cleanUser,
      referredBy: cleanRef,
      phoneKey: cleanPhoneKey,
    };
    try {
      const res = await createUserWithEmailAndPassword(auth, synthEmail, cleanPass);
      await updateProfile(res.user, { displayName: cleanUser }).catch(() => undefined);
      await ensureUserDoc(res.user, {
        username: cleanUser,
        displayName: cleanUser,
        referredBy: cleanRef,
        phoneKey: cleanPhoneKey,
      });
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
    if (!rawId || !cleanPass) throw new Error('Enter your username, email, or phone number and password.');

    let resolvedEmail = rawId.toLowerCase();
    if (!rawId.includes('@')) {
      const normUser = normalizeSlug(rawId);
      if (normUser.length < 3) throw new Error('Invalid login details or password.');
      try {
        const idxSnap = await getDoc(doc(db, 'loginIndex', normUser));
        if (!idxSnap.exists() || !idxSnap.data()?.email) {
          throw new Error('Invalid login details or password.');
        }
        resolvedEmail = String(idxSnap.data().email).trim().toLowerCase();
      } catch (err) {
        if (err instanceof Error && err.message === 'Invalid login details or password.') throw err;
        throw new Error('Invalid login details or password.');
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

  async verifyCurrentPassword(oldPassword: string) {
    const user = requireUser();
    if (!user.email) {
      throw new Error('Account email not available for password verification.');
    }
    if (!oldPassword) {
      throw new Error('Please enter your old password.');
    }
    const credential = EmailAuthProvider.credential(user.email, oldPassword);
    try {
      await reauthenticateWithCredential(user, credential);
      return true;
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/wrong-password' || code === 'auth/invalid-credential') {
        throw new Error('Incorrect old password. Please try again.');
      }
      if (code === 'auth/too-many-requests') {
        throw new Error('Too many wrong attempts. Please wait a few minutes and try again.');
      }
      throw new Error(formatAuthError(err));
    }
  },

  async changePassword(newPassword: string, oldPassword?: string) {
    const user = requireUser();
    if (!newPassword || newPassword.length < 6) {
      throw new Error('New password must be at least 6 characters.');
    }
    if (oldPassword) {
      await bridge.verifyCurrentPassword(oldPassword);
    }
    try {
      await updatePassword(user, newPassword);
    } catch (err) {
      throw new Error(formatAuthError(err));
    }
  },

  async sendPasswordReset(identifier: string) {
    const rawId = String(identifier || '').trim();
    if (!rawId) throw new Error('Please enter your registered email or username.');
    let targetEmail = rawId.toLowerCase();
    if (!rawId.includes('@')) {
      const normUser = normalizeSlug(rawId);
      if (normUser.length < 3) throw new Error('Please enter a valid email address or username.');
      const idxSnap = await getDoc(doc(db, 'loginIndex', normUser));
      if (!idxSnap.exists() || !idxSnap.data()?.email) {
        throw new Error('No account found with that username.');
      }
      targetEmail = String(idxSnap.data().email).trim().toLowerCase();
    }
    if (targetEmail.endsWith('@phone.dellinvestment.app')) {
      throw new Error('Phone-only accounts do not have a linked email for automatic reset. Please contact Customer Support.');
    }
    try {
      await sendPasswordResetEmail(auth, targetEmail);
      return targetEmail;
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
    snapState.isAdmin = false;
    snapState.profile = null;
    snapState.plans = [];
    snapState.transactions = [];
    snapState.deposits = [];
    snapState.withdrawals = [];
    snapState.allUsers = [];
    snapState.teamNodes = [];
    snapState.supportAlerts = [];
    await signOut(auth);
  },

  async saveProfile(payload: {
    displayName?: string;
    avatar?: string;
    walletAddress?: string;
    walletTrc20?: string;
    walletErc20?: string;
  }) {
    const user = requireUser();
    const cur = snapState.profile || {};
    const curUser = String(cur.username || 'member');
    const cleanName = String(payload.displayName ?? cur.displayName ?? curUser).trim().slice(0, 80) || curUser;
    const cleanAvatar = String(payload.avatar ?? cur.avatar ?? DEFAULT_AVATAR).trim().slice(0, 1200) || DEFAULT_AVATAR;
    const savedBep = String(cur.walletAddress || '').trim();
    const savedTrc = String(cur.walletTrc20 || '').trim();
    const savedErc = String(cur.walletErc20 || '').trim();
    const rawBep = savedBep || String(payload.walletAddress ?? '').trim().slice(0, 120);
    const rawTrc = savedTrc || String(payload.walletTrc20 ?? '').trim().slice(0, 120);
    const rawErc = savedErc || String(payload.walletErc20 ?? '').trim().slice(0, 120);
    if (!savedBep && rawBep && !/^0x[a-fA-F0-9]{16,118}$/.test(rawBep)) {
      throw new Error('BEP20 address must start with 0x (valid BNB Smart Chain address).');
    }
    if (!savedTrc && rawTrc && !/^T[1-9A-HJ-NP-Za-km-z]{24,58}$/.test(rawTrc)) {
      throw new Error('TRC20 address must start with T (valid TRON address).');
    }
    if (!savedErc && rawErc && !/^0x[a-fA-F0-9]{16,118}$/.test(rawErc)) {
      throw new Error('ERC20 address must start with 0x (valid Ethereum address).');
    }
    const path = `users/${user.uid}`;

    try {
      await updateDoc(doc(db, 'users', user.uid), {
        displayName: cleanName,
        avatar: cleanAvatar,
        walletAddress: rawBep,
        walletTrc20: rawTrc,
        walletErc20: rawErc,
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
  },

  async submitDeposit(payload: {
    amount: number;
    planId: string;
    purpose: string;
    walletUsed: string;
    network?: 'BEP20' | 'ERC20' | 'TRC20' | 'BTC';
    reviewEndsAt: number;
    senderName: string;
    txHash?: string;
    proofImage?: string;
  }) {
    const user = requireUser();
    const prof = snapState.profile || {};
    if (prof.isSuspended) {
      throw new Error(`Your account is suspended. ${prof.suspendedReason || 'Please contact support.'}`);
    }
    const hasPending = snapState.deposits.some(
      (d) => String(d.userId) === user.uid && String(d.status) === 'pending',
    );
    if (hasPending) {
      throw new Error('Your previous deposit is still pending review. Please wait for approval before submitting another deposit.');
    }
    const targetPlanId = String(payload.planId || '').trim();
    if (targetPlanId) {
      const slot = checkPlanSlotCooldown(targetPlanId);
      if (!slot.allowed) {
        throw new Error(`Next slot (#${slot.count + 1}) opens in ${formatRemainingDuration(slot.remainingMs)}.`);
      }
    }
    const netRaw = String(payload.network || 'BEP20').toUpperCase();
    const network: 'BEP20' | 'ERC20' | 'TRC20' | 'BTC' =
      netRaw === 'ERC20' ? 'ERC20' : netRaw === 'TRC20' ? 'TRC20' : netRaw === 'BTC' ? 'BTC' : 'BEP20';
    const senderName = String(payload.senderName || '').trim().slice(0, 80);
    const txHash = String(payload.txHash || '').trim().slice(0, 120);
    if (senderName.length < 2) {
      throw new Error('Please enter your Binance / sender account name so the owner can verify your payment.');
    }
    if (txHash) {
      if (txHash.length < 12) {
        throw new Error(`Please enter a valid ${network} Transaction Hash / TXID (at least 12 characters).`);
      }
      const txLower = txHash.toLowerCase();
      const dupTx = snapState.deposits.some(
        (d) =>
          String(d.userId) === user.uid &&
          String(d.status || '').toLowerCase() !== 'rejected' &&
          String(d.txHash || '').trim().toLowerCase() === txLower,
      );
      if (dupTx) {
        throw new Error('This TXID has already been submitted. Please enter a new transaction hash.');
      }
    }
    const rawProof = typeof payload.proofImage === 'string' ? payload.proofImage.trim() : '';
    const hasProof = Boolean(
      rawProof &&
        rawProof.length <= 120000 &&
        /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(rawProof),
    );
    if (rawProof && !hasProof) {
      throw new Error('Screenshot image is too large or invalid format. Please choose a smaller photo.');
    }
    const depId = safeId('DEP');
    const dateLabel = formatDateLabel();
    const fallbackWallet =
      network === 'ERC20'
        ? snapState.settings.walletErc20
        : network === 'TRC20'
          ? snapState.settings.walletTrc20
          : network === 'BTC'
            ? snapState.settings.walletBtc
            : snapState.settings.walletAddress;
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
        walletUsed: String(payload.walletUsed || fallbackWallet || snapState.settings.walletAddress).slice(0, 120),
        network,
        reviewEndsAt: Number(payload.reviewEndsAt),
        senderName,
        txHash,
        hasProof,
        status: 'pending',
        createdAtLabel: dateLabel,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      if (hasProof) {
        batch.set(doc(db, 'depositProofs', depId), {
          id: depId,
          userId: user.uid,
          imageData: rawProof,
          createdAt: serverTimestamp(),
        });
      }
      batch.set(doc(db, 'users', user.uid, 'transactions', depId), {
        id: depId,
        userId: user.uid,
        type: `Deposit (${network})`,
        category: 'deposit',
        amount: `+$${Number(payload.amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
        date: dateLabel,
        status: 'Pending',
        network,
        note: `${senderName}${txHash ? ` · TXID ${txHash.slice(0, 10)}…` : ''}${hasProof ? ' · Screenshot attached' : ''} · Awaiting review`.slice(0, 240),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
      return depId;
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `deposits/${depId}`);
    }
  },

  async getDepositProof(depId: string): Promise<string | null> {
    requireUser();
    const cleanId = String(depId || '').trim();
    if (!cleanId) return null;
    try {
      const snap = await getDoc(doc(db, 'depositProofs', cleanId));
      if (!snap.exists()) return null;
      const data = snap.data();
      return typeof data.imageData === 'string' ? data.imageData : null;
    } catch {
      return null;
    }
  },

  async submitWithdrawal(payload: {
    amount: number;
    destinationWallet: string;
    network?: 'BEP20' | 'TRC20' | 'ERC20';
    note: string;
  }) {
    const user = requireUser();
    const prof = snapState.profile || {};
    if (prof.isSuspended) {
      throw new Error(`Your account is suspended. ${prof.suspendedReason || 'Please contact support.'}`);
    }
    if (!snapState.settings.withdrawEnabled) {
      throw new Error('Withdrawals are temporarily paused for maintenance. Please try again later.');
    }
    const counts = (prof.planCounts as Record<string, number>) || {};
    const hasVip1 =
      Number(counts['plan-vip-1'] || 0) > 0 ||
      snapState.plans.some((p) => String(p.planId || '') === 'plan-vip-1');
    if (!hasVip1) {
      throw new Error('Must purchase VIP 1 first before withdrawing.');
    }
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
    const rawFee = snapState.settings.withdrawFeePct;
    const feePct = Number.isFinite(Number(rawFee)) ? Math.min(50, Math.max(0, Number(rawFee))) : 1;
    const feeAmount = Number(((amt * feePct) / 100).toFixed(2));
    const netAmount = Math.max(0, Number((amt - feeAmount).toFixed(2)));
    const nextBal = Math.max(0, Number((curBal - amt).toFixed(2)));
    const nextWithdrawable = Math.max(0, Number(Math.min(nextBal, curWithdrawable - amt).toFixed(2)));
    const netRaw = String(payload.network || 'BEP20').toUpperCase();
    const network: 'BEP20' | 'TRC20' | 'ERC20' | 'BTC' =
      netRaw === 'TRC20' ? 'TRC20' : netRaw === 'ERC20' ? 'ERC20' : netRaw === 'BTC' ? 'BTC' : 'BEP20';
    const walletField: 'walletTrc20' | 'walletErc20' | 'walletAddress' | null =
      network === 'TRC20' ? 'walletTrc20' : network === 'ERC20' ? 'walletErc20' : network === 'BEP20' ? 'walletAddress' : null;
    const savedWallet = walletField ? String(prof[walletField] || '').trim() : '';
    const dest = (savedWallet || String(payload.destinationWallet || '')).trim().slice(0, 120);
    if (network === 'TRC20') {
      if (!/^T[1-9A-HJ-NP-Za-km-z]{24,58}$/.test(dest)) {
        throw new Error('Enter a valid TRC20 (T...) TRON receiving address.');
      }
    } else if (network === 'BTC') {
      if (!/^(bc1|[13])[a-zA-HJ-NP-Z0-9]{20,90}$/.test(dest)) {
        throw new Error('Enter a valid BTC (bc1 / 1 / 3...) Bitcoin receiving address.');
      }
    } else {
      if (!/^0x[a-fA-F0-9]{16,118}$/.test(dest)) {
        throw new Error(`Enter a valid ${network} (0x...) receiving address.`);
      }
    }
    const note = String(payload.note || `${network} withdrawal request`).trim().slice(0, 200);
    const batch = writeBatch(db);
    try {
      const userUpdate: Record<string, unknown> = {
        balance: nextBal,
        withdrawableProfit: nextWithdrawable,
        updatedAt: serverTimestamp(),
      };
      if (walletField && !savedWallet && dest) {
        userUpdate[walletField] = dest;
      }
      batch.update(doc(db, 'users', user.uid), userUpdate);
      batch.set(doc(db, 'withdrawals', wdId), {
        id: wdId,
        userId: user.uid,
        userEmail: (user.email || '').slice(0, 200),
        userName: String(prof.displayName || user.displayName || 'Member').slice(0, 80),
        userIdCode: String(prof.userIdCode || 'DELL-000000').slice(0, 30),
        amount: amt,
        feeAmount,
        netAmount,
        destinationWallet: dest,
        network,
        note,
        status: 'pending',
        createdAtLabel: dateLabel,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, 'users', user.uid, 'transactions', wdId), {
        id: wdId,
        userId: user.uid,
        type: `Withdraw (${network})`,
        category: 'withdraw',
        amount: `-$${amt.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
        date: dateLabel,
        status: 'Pending',
        network,
        note: `To ${dest.slice(0, 10)}...${dest.slice(-6)}${feeAmount > 0 ? ` · Mgmt Fee (${feePct}%) -$${feeAmount.toFixed(2)} · Net Payout $${netAmount.toFixed(2)}` : ''} · ${note}`.slice(0, 240),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
      void syncTeamNodeSnapshot(user.uid, { balance: nextBal });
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
    if (prof.isSuspended) {
      throw new Error(`Your account is suspended. ${prof.suspendedReason || 'Please contact support.'}`);
    }
    const slot = checkPlanSlotCooldown(payload.planId);
    if (!slot.allowed) {
      throw new Error(`${payload.vip} slot #${slot.count + 1} opens in ${formatRemainingDuration(slot.remainingMs)}.`);
    }
    const curBal = Number(prof.balance || 0);
    const curWithdrawable = Number(prof.withdrawableProfit || 0);
    if (curBal < payload.priceNum) throw new Error('Insufficient balance.');
    const nextBal = Math.max(0, Number((curBal - payload.priceNum).toFixed(2)));
    const nextWithdrawable = Math.min(curWithdrawable, nextBal);
    const curCounts = { ...((prof.planCounts as Record<string, number>) || {}) };
    curCounts[payload.planId] = Number(curCounts[payload.planId] || 0) + 1;
    const instId = safeId('PLN');
    const txId = safeId('TXP');
    const profTxId = safeId('D1P');
    const cycleKey = getIstCycleKey();
    const day1Profit = Number(Number(payload.dailyProfit || 0).toFixed(2));
    const maxAllowedDay1 = Number((Number(payload.priceNum || 0) * 0.4).toFixed(2));
    const safeDay1Profit = Math.max(0, Math.min(day1Profit, maxAllowedDay1, 4000));
    const nextClaimable = Number((Number(prof.claimableProfit || 0) + safeDay1Profit).toFixed(2));
    const dateLabel = formatDateLabel();
    const batch = writeBatch(db);
    try {
      batch.update(doc(db, 'users', user.uid), {
        balance: nextBal,
        claimableProfit: nextClaimable,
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
        dailyProfit: safeDay1Profit || Number(payload.dailyProfit),
        durationDays: Number(payload.durationDays),
        daysSettled: 1,
        lastSettledCycle: cycleKey,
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
        network: 'Internal',
        note: `${payload.title} · Day-1 claim (+$${safeDay1Profit.toFixed(2)}) ready; next profit at 13:00 UTC`.slice(0, 240),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      if (safeDay1Profit > 0) {
        batch.set(doc(db, 'users', user.uid, 'transactions', profTxId), {
          id: profTxId,
          userId: user.uid,
          type: `${payload.vip} Day-1 Profit`,
          category: 'profit',
          amount: `+$${safeDay1Profit.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
          date: dateLabel,
          status: 'Claimable',
          network: 'Internal',
          note: `1-time claim unlocked on activation · Next profit at 13:00 UTC`.slice(0, 240),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
      if (snapState.profile) {
        snapState.profile.balance = nextBal;
        snapState.profile.claimableProfit = nextClaimable;
        snapState.profile.withdrawableProfit = nextWithdrawable;
        snapState.profile.planCounts = curCounts;
      }
      void syncTeamNodeSnapshot(user.uid, { balance: nextBal, hasActivePlan: true });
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
      if (snapState.profile) {
        snapState.profile.balance = nextBal;
        snapState.profile.claimableProfit = 0;
        snapState.profile.withdrawableProfit = nextWithdrawable;
      }
      void syncTeamNodeSnapshot(user.uid, { balance: nextBal });
      return claimable;
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `users/${user.uid}`);
    }
  },

  async settleDailyCycle() {
    const user = requireUser();
    const prof = snapState.profile || {};
    const cycleKey = getIstCycleKey();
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
        type: 'Daily Profit (13:00 UTC)',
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
      if (snapState.profile) {
        snapState.profile.claimableProfit = nextClaimable;
        snapState.profile.lastCycleKey = cycleKey;
      }
      for (const u of updates) {
        const match = snapState.plans.find((p) => String(p.id) === u.id);
        if (match) {
          match.daysSettled = u.nextDays;
          match.lastSettledCycle = cycleKey;
          match.status = u.done ? 'completed' : 'active';
        }
      }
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
    const commissionsPaid: Array<{ level: number; uid: string; username: string; amount: number }> = [];
    const uplineNodeUpdates: Array<{ uid: string; balance: number }> = [];
    try {
      const targetUserSnap = await getDoc(doc(db, 'users', targetUid));
      const targetData = targetUserSnap.exists() ? targetUserSnap.data() : {};

      batch.update(doc(db, 'deposits', depId), {
        status: 'approved',
        updatedAt: serverTimestamp(),
      });
      let planActivated = false;
      let txNote = 'Approved · Credited to balance';
      if (linkedPlan) {
        const curBal = Number(targetData.balance || 0);
        const curWp = Number(targetData.withdrawableProfit || 0);
        const shortfallFromWallet = Math.max(0, Number((linkedPlan.priceNum - amount).toFixed(2)));
        const overpay = Math.max(0, Number((amount - linkedPlan.priceNum).toFixed(2)));

        if (curBal + 0.001 >= shortfallFromWallet) {
          planActivated = true;
          const nextBal = Math.max(0, Number((curBal - shortfallFromWallet + overpay).toFixed(2)));
          // Spend fresh deposit first; profit stays withdrawable unless needed for the plan
          const curNonProfit = Math.max(0, curBal - curWp);
          const profitSpent = Math.max(0, shortfallFromWallet - curNonProfit);
          const nextWp = Math.max(0, Number(Math.min(nextBal, curWp - profitSpent).toFixed(2)));

          const curCounts = { ...((targetData.planCounts as Record<string, number>) || {}) };
          curCounts[linkedPlan.id] = Number(curCounts[linkedPlan.id] || 0) + 1;
          const instId = safeId('PLN');
          const cycleKey = getIstCycleKey();
          batch.update(doc(db, 'users', targetUid), {
            balance: nextBal,
            withdrawableProfit: nextWp,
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
            sourceLabel: `${String(dep.network || 'BEP20').toUpperCase()} Approved`,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          const profTxId = safeId('D1P');
          batch.set(doc(db, 'users', targetUid, 'transactions', profTxId), {
            id: profTxId,
            userId: targetUid,
            type: `${linkedPlan.vip} Day-1 Profit`,
            category: 'profit',
            amount: `+$${linkedPlan.dailyProfit.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
            date: formatDateLabel(),
            status: 'Claimable',
            network: 'Internal',
            note: `Day-1 profit ready to claim for ${cycleKey}`.slice(0, 240),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          txNote = shortfallFromWallet > 0
            ? `Approved · Combined with $${shortfallFromWallet.toFixed(2)} wallet to activate ${linkedPlan.vip}`.slice(0, 240)
            : `Approved · ${linkedPlan.vip} activated`;
        } else {
          // Combined balance is still below plan price: credit deposit as fresh balance (plan purchase required)
          batch.update(doc(db, 'users', targetUid), {
            balance: increment(amount),
            updatedAt: serverTimestamp(),
          });
          txNote = 'Approved · Credited to balance';
        }
      } else {
        batch.update(doc(db, 'users', targetUid), {
          balance: increment(amount),
          updatedAt: serverTimestamp(),
        });
      }
      batch.update(doc(db, 'users', targetUid, 'transactions', depId), {
        status: 'Approved',
        note: txNote,
        updatedAt: serverTimestamp(),
      });

      // First approved deposit only: auto-credit L1 (15%), L2 (3%), L3 (1%) Team Commissions
      if (amount > 0) {
        const priorDepsSnap = await getDocs(query(collection(db, 'deposits'), where('userId', '==', targetUid), limit(50)));
        const hasPriorApproved = priorDepsSnap.docs.some(
          (d) => d.id !== depId && String(d.data()?.status || '').toLowerCase() === 'approved',
        );
        if (!hasPriorApproved) {
          const normCode = (v: unknown) => String(v || '').trim().toLowerCase().replace(/^@+/, '');
          const codeToUser = new Map<string, { uid: string; username: string; referredBy: string }>();
          const registerCandidate = (u: Record<string, unknown>) => {
            const uid = String(u.uid || u.id || '').trim();
            if (!uid) return;
            const entry = {
              uid,
              username: String(u.username || 'member'),
              referredBy: normCode(u.referredBy),
            };
            const un = normCode(u.username);
            const idc = normCode(u.userIdCode);
            if (un && !codeToUser.has(un)) codeToUser.set(un, entry);
            if (idc && !codeToUser.has(idc)) codeToUser.set(idc, entry);
            if (String(u.email || '').trim().toLowerCase() === ADMIN_EMAIL) {
              OWNER_REFERRAL_CODES.forEach((c) => {
                const nc = normCode(c);
                if (nc) codeToUser.set(nc, entry);
              });
            }
          };
          snapState.allUsers.forEach(registerCandidate);
          snapState.teamNodes.forEach(registerCandidate);

          const promoActive = isNewYearRefPromoActive();
          const l1Pct = getCurrentL1RatePct();
          const rates: Array<{ level: number; pct: number }> = [
            { level: 1, pct: l1Pct },
            { level: 2, pct: 3 },
            { level: 3, pct: 1 },
          ];
          const targetUsername = String(targetData.username || dep.userName || 'member').slice(0, 30);
          const visited = new Set<string>([targetUid]);
          let cursorRef = normCode(targetData.referredBy);
          const dateLabel = formatDateLabel();

          for (const { level, pct } of rates) {
            if (!cursorRef) break;
            let uplineUid = codeToUser.get(cursorRef)?.uid || '';
            let uplineUsername = codeToUser.get(cursorRef)?.username || 'member';
            let uplineReferredBy = codeToUser.get(cursorRef)?.referredBy || '';

            if (!uplineUid) {
              try {
                const refSnap = await getDoc(doc(db, 'referrals', cursorRef));
                if (refSnap.exists()) {
                  uplineUid = String(refSnap.data()?.ownerUid || '').trim();
                }
              } catch {
                // Ignore invalid referral doc lookup
              }
            }
            if (!uplineUid || visited.has(uplineUid)) break;
            visited.add(uplineUid);

            const uplineDoc = await getDoc(doc(db, 'users', uplineUid));
            if (!uplineDoc.exists()) break;
            const uplineData = uplineDoc.data() || {};
            uplineUsername = String(uplineData.username || uplineUsername || 'member').slice(0, 30);
            uplineReferredBy = normCode(uplineData.referredBy || uplineReferredBy);

            const comm = Number(((amount * pct) / 100).toFixed(2));
            if (comm >= 0.01) {
              const txId = `TC-L${level}-${depId}`.slice(0, 128);
              const existingTx = await getDoc(doc(db, 'users', uplineUid, 'transactions', txId));
              if (!existingTx.exists()) {
                const uplineNextBal = clampTeamBalance(Number(uplineData.balance || 0) + comm);
                batch.update(doc(db, 'users', uplineUid), {
                  balance: increment(comm),
                  withdrawableProfit: increment(comm),
                  updatedAt: serverTimestamp(),
                });
                batch.set(doc(db, 'users', uplineUid, 'transactions', txId), {
                  id: txId,
                  userId: uplineUid,
                  type: `Team L${level} Commission`,
                  category: 'bonus',
                  amount: `+$${comm.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
                  date: dateLabel,
                  status: 'Completed',
                  network: 'Internal',
                  note: `${pct}% L${level}${level === 1 && promoActive ? ' New Year Promo' : ''} commission from @${targetUsername}'s first deposit ($${amount.toFixed(2)})`.slice(0, 240),
                  createdAt: serverTimestamp(),
                  updatedAt: serverTimestamp(),
                });
                commissionsPaid.push({ level, uid: uplineUid, username: uplineUsername, amount: comm });
                uplineNodeUpdates.push({ uid: uplineUid, balance: uplineNextBal });
              }
            }
            cursorRef = uplineReferredBy;
          }
        }
      }

      await batch.commit();
      uplineNodeUpdates.forEach((u) => {
        void syncTeamNodeSnapshot(u.uid, { balance: u.balance });
      });
      {
        const targetStartBal = Number(targetData.balance || 0);
        const estimatedTargetBal = linkedPlan && planActivated
          ? clampTeamBalance(targetStartBal + amount - Number(linkedPlan.priceNum || 0))
          : clampTeamBalance(targetStartBal + amount);
        void syncTeamNodeSnapshot(targetUid, {
          balance: estimatedTargetBal,
          ...(planActivated ? { hasActivePlan: true } : {}),
        });
      }
      return { commissionsPaid, planActivated };
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `deposits/${depId}`);
      throw err;
    }
  },

  async adminRejectDeposit(dep: Record<string, unknown>, reason = '') {
    if (!snapState.isAdmin) throw new Error('Admin access required.');
    const depId = String(dep.id);
    const targetUid = String(dep.userId);
    const cleanReason = String(reason || '').trim().slice(0, 200);
    const batch = writeBatch(db);
    try {
      batch.update(doc(db, 'deposits', depId), {
        status: 'rejected',
        rejectReason: cleanReason || 'Rejected by admin',
        updatedAt: serverTimestamp(),
      });
      batch.update(doc(db, 'users', targetUid, 'transactions', depId), {
        status: 'Rejected',
        note: cleanReason ? `Rejected: ${cleanReason}`.slice(0, 240) : 'Deposit request rejected by admin',
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `deposits/${depId}`);
    }
  },

  async adminApproveWithdraw(wd: Record<string, unknown>, payoutTxHash = '') {
    if (!snapState.isAdmin) throw new Error('Admin access required.');
    const wdId = String(wd.id);
    const targetUid = String(wd.userId);
    const cleanTx = String(payoutTxHash || '').trim().slice(0, 120);
    const wdNetRaw = String(wd.network || 'BEP20').toUpperCase();
    const wdNet = wdNetRaw === 'TRC20' ? 'TRC20' : wdNetRaw === 'ERC20' ? 'ERC20' : wdNetRaw === 'BTC' ? 'BTC' : 'BEP20';
    const batch = writeBatch(db);
    try {
      batch.update(doc(db, 'withdrawals', wdId), {
        status: 'paid',
        payoutTxHash: cleanTx,
        updatedAt: serverTimestamp(),
      });
      batch.update(doc(db, 'users', targetUid, 'transactions', wdId), {
        status: 'Paid',
        note: cleanTx ? `Paid via ${wdNet} · TXID ${cleanTx.slice(0, 14)}…`.slice(0, 240) : `Paid via ${wdNet} by admin`,
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `withdrawals/${wdId}`);
    }
  },

  async adminRejectWithdraw(wd: Record<string, unknown>, reason = '') {
    if (!snapState.isAdmin) throw new Error('Admin access required.');
    const wdId = String(wd.id);
    const targetUid = String(wd.userId);
    const amount = Number(wd.amount || 0);
    const cleanReason = String(reason || '').trim().slice(0, 200);
    const rfId = safeId('RF');
    const batch = writeBatch(db);
    try {
      batch.update(doc(db, 'withdrawals', wdId), {
        status: 'rejected',
        rejectReason: cleanReason || 'Rejected & refunded by admin',
        updatedAt: serverTimestamp(),
      });
      batch.update(doc(db, 'users', targetUid, 'transactions', wdId), {
        status: 'Rejected',
        note: cleanReason ? `Rejected & refunded: ${cleanReason}`.slice(0, 240) : 'Withdrawal rejected & refunded',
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
        network: (() => {
          const n = String(wd.network || 'BEP20').toUpperCase();
          return n === 'TRC20' ? 'TRC20' : n === 'ERC20' ? 'ERC20' : n === 'BTC' ? 'BTC' : 'BEP20';
        })(),
        note: `Refunded rejected request ${wdId}${cleanReason ? ` · ${cleanReason}` : ''}`.slice(0, 240),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
      const targetDocSnap = await getDoc(doc(db, 'users', targetUid)).catch(() => null);
      if (targetDocSnap && targetDocSnap.exists()) {
        void syncTeamNodeSnapshot(targetUid, { balance: Number(targetDocSnap.data()?.balance || 0) });
      }
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `withdrawals/${wdId}`);
    }
  },

  async adminSetUserSuspended(targetUid: string, isSuspended: boolean, reason = '') {
    if (!snapState.isAdmin) throw new Error('Admin access required.');
    const cleanUid = String(targetUid || '').trim();
    if (!cleanUid || cleanUid === currentUser?.uid) {
      throw new Error('Cannot suspend the owner/admin account.');
    }
    try {
      await updateDoc(doc(db, 'users', cleanUid), {
        isSuspended: Boolean(isSuspended),
        suspendedReason: isSuspended ? String(reason || 'Policy violation / review').trim().slice(0, 200) : '',
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${cleanUid}`);
    }
  },

  async adminAdjustUserBalance(targetUid: string, newBalance: number, adjustNote = '') {
    if (!snapState.isAdmin) throw new Error('Admin access required.');
    const cleanUid = String(targetUid || '').trim();
    const cleanBal = Number(newBalance);
    if (!cleanUid) throw new Error('Invalid user.');
    if (!Number.isFinite(cleanBal) || cleanBal < 0 || cleanBal > 100000000) {
      throw new Error('Balance must be between $0 and $100,000,000.');
    }
    const finalBal = Number(cleanBal.toFixed(2));
    const txId = safeId('ADJ');
    const batch = writeBatch(db);
    try {
      batch.update(doc(db, 'users', cleanUid), {
        balance: finalBal,
        withdrawableProfit: finalBal,
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, 'users', cleanUid, 'transactions', txId), {
        id: txId,
        userId: cleanUid,
        type: 'Admin Adjustment',
        category: 'bonus',
        amount: `$${finalBal.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
        date: formatDateLabel(),
        status: 'Completed',
        network: 'Internal',
        note: String(adjustNote || 'Balance updated by admin').trim().slice(0, 240),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
      void syncTeamNodeSnapshot(cleanUid, { balance: finalBal });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${cleanUid}`);
    }
  },

  async adminSendBonus(targetUid: string, amount: number, bonusNote = '', bonusTitle = '') {
    if (!snapState.isAdmin) throw new Error('Admin access required.');
    const cleanUid = String(targetUid || '').trim();
    const cleanAmt = Number(amount);
    if (!cleanUid || !/^[a-zA-Z0-9_-]{1,128}$/.test(cleanUid)) {
      throw new Error('Invalid user.');
    }
    if (!Number.isFinite(cleanAmt) || cleanAmt <= 0 || cleanAmt > 1000000) {
      throw new Error('Bonus amount must be between $0.01 and $1,000,000.');
    }
    const finalAmt = Number(cleanAmt.toFixed(2));
    const txId = safeId('BON');
    const safeTitle = String(bonusTitle || '').replace(/\r?\n/g, ' ').trim().slice(0, 60);
    const safeBody = String(bonusNote || 'Congratulations! Dell Tech credited a bonus to your balance.').replace(/\r?\n/g, ' ').trim().slice(0, 175);
    const cleanNote = (safeTitle ? `${safeTitle}\n${safeBody}` : safeBody).slice(0, 240);
    const batch = writeBatch(db);
    try {
      batch.update(doc(db, 'users', cleanUid), {
        balance: increment(finalAmt),
        withdrawableProfit: increment(finalAmt),
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, 'users', cleanUid, 'transactions', txId), {
        id: txId,
        userId: cleanUid,
        type: 'Admin Bonus',
        category: 'bonus',
        amount: `+$${finalAmt.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
        date: formatDateLabel(),
        status: 'Completed',
        network: 'Internal',
        note: cleanNote,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
      const targetDocSnap = await getDoc(doc(db, 'users', cleanUid)).catch(() => null);
      if (targetDocSnap && targetDocSnap.exists()) {
        void syncTeamNodeSnapshot(cleanUid, { balance: Number(targetDocSnap.data()?.balance || 0) });
      }
      return { txId, amount: finalAmt };
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `users/${cleanUid}`);
    }
  },

  async adminGetUserDetails(targetUid: string) {
    if (!snapState.isAdmin) throw new Error('Admin access required.');
    const cleanUid = String(targetUid || '').trim();
    if (!cleanUid || !/^[a-zA-Z0-9_-]{1,128}$/.test(cleanUid)) {
      throw new Error('Invalid user ID.');
    }
    try {
      const [userSnap, plansSnap, txSnap] = await Promise.all([
        getDoc(doc(db, 'users', cleanUid)),
        getDocs(query(collection(db, 'users', cleanUid, 'plans'), limit(50))),
        getDocs(query(collection(db, 'users', cleanUid, 'transactions'), limit(80))),
      ]);
      const profile = userSnap.exists() ? ({ ...userSnap.data(), uid: userSnap.id } as Record<string, unknown>) : null;
      const plans = sortByCreatedDesc(plansSnap.docs.map((d) => ({ ...d.data(), id: d.id })));
      const transactions = sortByCreatedDesc(txSnap.docs.map((d) => ({ ...d.data(), id: d.id })));
      return { profile, plans, transactions };
    } catch (err) {
      handleFirestoreError(err, OperationType.GET, `users/${cleanUid}`);
      throw err;
    }
  },

  async adminUpdateSettings(payload: {
    walletAddress: string;
    walletErc20?: string;
    walletTrc20?: string;
    walletBtc?: string;
    minWithdraw: number;
    maxWithdraw: number;
    siteDomain?: string;
    withdrawFeePct?: number;
    withdrawEnabled?: boolean;
    telegramUrl?: string;
    whatsappUrl?: string;
    youtubeUrl?: string;
    xUrl?: string;
    supportEmail?: string;
    announcementEnabled?: boolean;
    announcementTitle?: string;
    announcementBody?: string;
  }) {
    if (!snapState.isAdmin) throw new Error('Admin access required.');
    const sanitizeUrl = (raw: string | undefined, label: string) => {
      let u = String(raw || '').trim();
      if (!u) return '';
      if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
      u = u.replace(/^http:\/\//i, 'https://').split('#')[0].split('?')[0].replace(/\/+$/, '');
      if (u.length > 200 || !/^https:\/\/[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(:[0-9]{1,5})?(\/.*)?$/.test(u)) {
        throw new Error(`Enter a valid HTTPS URL for ${label} or leave blank.`);
      }
      return u;
    };
    const cleanBep = String(payload.walletAddress ?? snapState.settings.walletAddress ?? '').trim().slice(0, 120);
    const cleanErc = String(payload.walletErc20 ?? snapState.settings.walletErc20 ?? '').trim().slice(0, 120);
    const cleanTrc = String(payload.walletTrc20 ?? snapState.settings.walletTrc20 ?? '').trim().slice(0, 120);
    const cleanBtc = String(payload.walletBtc ?? snapState.settings.walletBtc ?? '').trim().slice(0, 120);
    if (cleanBep && !/^0x[a-fA-F0-9]{20,64}$/.test(cleanBep)) {
      throw new Error('BEP20 address must start with 0x.');
    }
    if (cleanErc && !/^0x[a-fA-F0-9]{20,64}$/.test(cleanErc)) {
      throw new Error('ETH / ERC20 address must start with 0x.');
    }
    if (cleanTrc && !/^T[1-9A-HJ-NP-Za-km-z]{25,40}$/.test(cleanTrc)) {
      throw new Error('TRC20 address must start with T.');
    }
    if (cleanBtc && !/^(bc1|[13])[a-zA-HJ-NP-Z0-9]{20,62}$/.test(cleanBtc)) {
      throw new Error('BTC address must start with bc1, 1, or 3.');
    }
    const cleanDomain = sanitizeUrl(payload.siteDomain ?? snapState.settings.siteDomain, 'Official Domain').slice(0, 160);
    const cleanTelegram = sanitizeUrl(payload.telegramUrl ?? snapState.settings.telegramUrl, 'Telegram Link');
    const cleanWhatsapp = sanitizeUrl(payload.whatsappUrl ?? snapState.settings.whatsappUrl, 'WhatsApp Link');
    const cleanYoutube = sanitizeUrl(payload.youtubeUrl ?? snapState.settings.youtubeUrl, 'YouTube Link');
    const cleanX = sanitizeUrl(payload.xUrl ?? snapState.settings.xUrl, 'X Link');
    const cleanSupportEmail = String(payload.supportEmail ?? snapState.settings.supportEmail ?? '').trim().slice(0, 160);
    if (cleanSupportEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanSupportEmail)) {
      throw new Error('Enter a valid support email address (or leave blank).');
    }
    const rawFee = payload.withdrawFeePct ?? snapState.settings.withdrawFeePct ?? 1;
    const feePct = Number.isFinite(Number(rawFee)) ? Math.min(50, Math.max(0, Number(rawFee))) : 1;
    try {
      await setDoc(doc(db, 'settings', 'app'), {
        walletAddress: cleanBep,
        walletErc20: cleanErc,
        walletTrc20: cleanTrc,
        walletBtc: cleanBtc,
        minWithdraw: Number(payload.minWithdraw),
        maxWithdraw: Number(payload.maxWithdraw),
        siteDomain: cleanDomain,
        withdrawFeePct: Number(feePct.toFixed(2)),
        withdrawEnabled: typeof payload.withdrawEnabled === 'boolean' ? payload.withdrawEnabled : snapState.settings.withdrawEnabled,
        telegramUrl: cleanTelegram,
        whatsappUrl: cleanWhatsapp,
        youtubeUrl: cleanYoutube,
        xUrl: cleanX,
        supportEmail: cleanSupportEmail,
        announcementEnabled: typeof payload.announcementEnabled === 'boolean' ? payload.announcementEnabled : snapState.settings.announcementEnabled,
        announcementTitle: String(payload.announcementTitle ?? snapState.settings.announcementTitle ?? DEFAULT_ANNOUNCEMENT_TITLE).trim().slice(0, 100),
        announcementBody: normalizeCycleCopy(String(payload.announcementBody ?? snapState.settings.announcementBody ?? DEFAULT_ANNOUNCEMENT_BODY).trim()).slice(0, 400),
        customNotifId: String(snapState.settings.customNotifId || '').trim().slice(0, 60),
        customNotifTitle: String(snapState.settings.customNotifTitle || '').trim().slice(0, 100),
        customNotifBody: String(snapState.settings.customNotifBody || '').trim().slice(0, 400),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, 'settings/app');
    }
  },

  async adminBroadcastNotification(title: string, body: string) {
    if (!snapState.isAdmin) throw new Error('Admin access required.');
    const cleanTitle = String(title || '').trim().slice(0, 100);
    const cleanBody = String(body || '').trim().slice(0, 400);
    if (!cleanTitle || !cleanBody) {
      throw new Error('Enter both notification title and message.');
    }
    const notifId = safeId('NTF').slice(0, 60);
    try {
      await setDoc(doc(db, 'settings', 'app'), {
        walletAddress: String(snapState.settings.walletAddress || '').trim().slice(0, 120),
        walletErc20: String(snapState.settings.walletErc20 || '').trim().slice(0, 120),
        walletTrc20: String(snapState.settings.walletTrc20 || '').trim().slice(0, 120),
        walletBtc: String(snapState.settings.walletBtc || '').trim().slice(0, 120),
        minWithdraw: Number(snapState.settings.minWithdraw || 15),
        maxWithdraw: Number(snapState.settings.maxWithdraw || 99999),
        siteDomain: String(snapState.settings.siteDomain || '').trim().slice(0, 160),
        withdrawFeePct: Number.isFinite(Number(snapState.settings.withdrawFeePct)) ? Number(snapState.settings.withdrawFeePct) : 1,
        withdrawEnabled: snapState.settings.withdrawEnabled !== false,
        telegramUrl: String(snapState.settings.telegramUrl || '').trim().slice(0, 200),
        whatsappUrl: String(snapState.settings.whatsappUrl || '').trim().slice(0, 200),
        youtubeUrl: String(snapState.settings.youtubeUrl || '').trim().slice(0, 200),
        xUrl: String(snapState.settings.xUrl || '').trim().slice(0, 200),
        supportEmail: String(snapState.settings.supportEmail || '').trim().slice(0, 160),
        announcementEnabled: snapState.settings.announcementEnabled !== false,
        announcementTitle: String(snapState.settings.announcementTitle || DEFAULT_ANNOUNCEMENT_TITLE).trim().slice(0, 100),
        announcementBody: String(snapState.settings.announcementBody || DEFAULT_ANNOUNCEMENT_BODY).trim().slice(0, 400),
        customNotifId: notifId,
        customNotifTitle: cleanTitle,
        customNotifBody: cleanBody,
        updatedAt: serverTimestamp(),
      });
      return { notifId, title: cleanTitle, body: cleanBody };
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

  async reportSupportAlert(payload: { question: string; reason: string }) {
    const user = requireUser();
    const cleanQuestion = String(payload.question || '').trim().slice(0, 400);
    if (!cleanQuestion) return null;
    const cleanReason = String(payload.reason || 'Restricted / admin-related inquiry').trim().slice(0, 120);
    const prof = snapState.profile || {};
    const alertId = safeId('ALT');
    const userName = String(prof.displayName || prof.username || user.displayName || 'Member').trim().slice(0, 80);
    const userEmail = String(prof.email || user.email || '').trim().slice(0, 200);
    const userIdCode = String(prof.userIdCode || user.uid.slice(0, 8)).trim().slice(0, 30);
    try {
      await setDoc(doc(db, 'supportAlerts', alertId), {
        id: alertId,
        userId: user.uid,
        userName: userName || 'Member',
        userEmail,
        userIdCode: userIdCode || 'DT-MEMBER',
        question: cleanQuestion,
        reason: cleanReason,
        status: 'open',
        createdAtLabel: formatDateLabel(),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      return { alertId };
    } catch (err) {
      console.warn('Could not log support alert:', err);
      return null;
    }
  },

  async adminMarkSupportAlertReviewed(alertId: string) {
    if (!snapState.isAdmin) throw new Error('Admin access required.');
    const cleanId = String(alertId || '').trim();
    if (!cleanId) throw new Error('Alert ID is required.');
    try {
      await updateDoc(doc(db, 'supportAlerts', cleanId), {
        status: 'reviewed',
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `supportAlerts/${cleanId}`);
    }
  },

  async adminReplySupportAlert(alert: { id: string; userId: string }, replyText: string) {
    if (!snapState.isAdmin) throw new Error('Admin access required.');
    const cleanId = String(alert?.id || '').trim();
    const cleanUid = String(alert?.userId || '').trim();
    const cleanReply = String(replyText || '').replace(/\r?\n/g, ' ').trim().slice(0, 240);
    if (!cleanId || !/^[a-zA-Z0-9_-]{1,128}$/.test(cleanId)) {
      throw new Error('Invalid support alert ID.');
    }
    if (!cleanUid || !/^[a-zA-Z0-9_-]{1,128}$/.test(cleanUid)) {
      throw new Error('Invalid user ID.');
    }
    if (cleanReply.length < 2) {
      throw new Error('Please enter a reply message.');
    }
    const txId = safeId('REP');
    const batch = writeBatch(db);
    try {
      batch.set(doc(db, 'users', cleanUid, 'transactions', txId), {
        id: txId,
        userId: cleanUid,
        type: 'Support Reply',
        category: 'bonus',
        amount: 'Reply',
        date: formatDateLabel(),
        status: 'Completed',
        network: 'Support',
        note: cleanReply,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.update(doc(db, 'supportAlerts', cleanId), {
        status: 'reviewed',
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
      return { txId };
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, `supportAlerts/${cleanId}`);
    }
  },
};

if (typeof window !== 'undefined') {
  window.fbBridge = bridge;
}

export default bridge;
