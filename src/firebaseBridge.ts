import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithPopup,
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
export const googleProvider = new GoogleAuthProvider();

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
  uid: string | null;
  email: string | null;
  profile: Record<string, unknown> | null;
  plans: Record<string, unknown>[];
  transactions: Record<string, unknown>[];
  deposits: Record<string, unknown>[];
  withdrawals: Record<string, unknown>[];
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
  uid: null,
  email: null,
  profile: null,
  plans: [],
  transactions: [],
  deposits: [],
  withdrawals: [],
  settings: {
    walletAddress: DEFAULT_WALLET,
    minWithdraw: 15,
    maxWithdraw: 2500,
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
      settings: { ...snapState.settings },
    });
  }
}

function clearListeners() {
  unsubs.forEach((fn) => fn());
  unsubs = [];
}

async function ensureUserDoc(user: User) {
  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  try {
    const existing = await getDoc(ref);
    if (!existing.exists()) {
      const displayName = (user.displayName || user.email?.split('@')[0] || 'Member').slice(0, 80);
      await setDoc(ref, {
        uid: user.uid,
        email: (user.email || '').slice(0, 200),
        displayName,
        username: sanitizeUsername(displayName),
        userIdCode: `DELL-${Math.floor(100000 + Math.random() * 899999)}`,
        avatar: (user.photoURL || DEFAULT_AVATAR).slice(0, 400),
        walletAddress: '',
        balance: 0,
        claimableProfit: 0,
        planCounts: {},
        lastCycleKey: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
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
            maxWithdraw: Number(d.maxWithdraw) >= 1 ? Number(d.maxWithdraw) : 2500,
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
}

onAuthStateChanged(auth, async (user) => {
  currentUser = user;
  snapState.authReady = true;
  if (!user) {
    clearListeners();
    snapState.isSignedIn = false;
    snapState.isAdmin = false;
    snapState.uid = null;
    snapState.email = null;
    snapState.profile = null;
    snapState.plans = [];
    snapState.transactions = [];
    snapState.deposits = [];
    snapState.withdrawals = [];
    emitSync();
    return;
  }

  snapState.isSignedIn = true;
  snapState.isAdmin = checkIsAdmin(user);
  snapState.uid = user.uid;
  snapState.email = user.email;
  emitSync();

  try {
    await ensureUserDoc(user);
    attachUserListeners(user);
  } catch (err) {
    console.error('Firebase boot error:', err);
  }
});

const requireUser = () => {
  if (!currentUser) throw new Error('Please sign in with Google first.');
  return currentUser;
};

const bridge = {
  ADMIN_EMAIL,
  getSnapshot: () => ({ ...snapState }),

  async signInWithGoogle() {
    const res = await signInWithPopup(auth, googleProvider);
    return res.user;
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
    const cleanName = String(payload.displayName ?? cur.displayName ?? 'Member').trim().slice(0, 80) || 'Member';
    const rawUser = String(payload.username ?? cur.username ?? 'member_100').trim().replace(/[^a-zA-Z0-9_]/g, '');
    const cleanUser = (rawUser.length >= 3 ? rawUser : 'member_100').slice(0, 30);
    const cleanAvatar = String(payload.avatar ?? cur.avatar ?? DEFAULT_AVATAR).trim().slice(0, 400) || DEFAULT_AVATAR;
    const cleanWallet = String(payload.walletAddress ?? cur.walletAddress ?? '').trim().slice(0, 120);
    const path = `users/${user.uid}`;
    try {
      await updateDoc(doc(db, 'users', user.uid), {
        displayName: cleanName,
        username: cleanUser,
        avatar: cleanAvatar,
        walletAddress: cleanWallet,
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
    const amt = Number(payload.amount);
    if (amt > curBal) throw new Error('Insufficient balance for this withdrawal.');
    const nextBal = Math.max(0, Number((curBal - amt).toFixed(2)));
    const dest = String(payload.destinationWallet || '').trim().slice(0, 120);
    const note = String(payload.note || 'BEP20 withdrawal request').trim().slice(0, 200);
    const batch = writeBatch(db);
    try {
      batch.update(doc(db, 'users', user.uid), {
        balance: nextBal,
        updatedAt: serverTimestamp(),
      });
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
    if (curBal < payload.priceNum) throw new Error('Insufficient balance.');
    const nextBal = Math.max(0, Number((curBal - payload.priceNum).toFixed(2)));
    const curCounts = { ...((prof.planCounts as Record<string, number>) || {}) };
    curCounts[payload.planId] = Number(curCounts[payload.planId] || 0) + 1;
    const instId = safeId('PLN');
    const txId = safeId('TXP');
    const dateLabel = formatDateLabel();
    const batch = writeBatch(db);
    try {
      batch.update(doc(db, 'users', user.uid), {
        balance: nextBal,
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
    const nextBal = Number((curBal + claimable).toFixed(2));
    const txId = safeId('CLM');
    const dateLabel = formatDateLabel();
    const batch = writeBatch(db);
    try {
      batch.update(doc(db, 'users', user.uid), {
        balance: nextBal,
        claimableProfit: 0,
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
};

if (typeof window !== 'undefined') {
  window.fbBridge = bridge;
}

export default bridge;
