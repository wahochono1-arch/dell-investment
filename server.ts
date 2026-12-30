import dotenv from 'dotenv';
dotenv.config();

import express, { type Request, type Response } from 'express';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const isProd = process.env.NODE_ENV === 'production';

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

interface ChatTurn {
  role: 'user' | 'assistant';
  text: string;
}

const RESTRICTED_PATTERNS: { pattern: RegExp; reason: string }[] = [
  {
    pattern: /\b(admin\s*(account|panel|login|password|pass|email|gmail|id|number|phone|whatsapp|wallet|address|secret|key|access|details|info|kon\s*hai|ka\s*account|ki\s*detail|ka\s*number|ka\s*pass)|owner\s*(account|email|gmail|password|phone|number|whatsapp|wallet|address|personal|details|info|kon\s*hai))\b/i,
    reason: 'Admin / owner account or personal info request',
  },
  {
    pattern: /(ایڈمن|اونر|مالک).*(اکاؤنٹ|پاسورڈ|ای میل|نمبر|والیٹ|معلومات|کون|ذاتی|پینل)/i,
    reason: 'Admin / owner personal info request (Urdu)',
  },
  {
    pattern: /\b(free\s*(money|usd|usdt|dollar|bonus|balance|paise|paisay)|give\s*me\s*(money|usd|usdt|dollar|bonus|balance)|send\s*(me\s*)?(money|usd|usdt|dollar|bonus|paise)|mujhe\s*(free\s*)?(paise|paisay|bonus|dollar|usd|balance)\s*(do|de\s*do|bhej|bhejo|chahiye)|paise\s*(mang|maang|bhej|de\s*do|chahiye)|udhar|loan\s*do|bina\s*deposit\s*bonus|hack|bypass|exploit|database|firestore|api\s*key|secret\s*key|source\s*code|other\s*user|doosre\s*user|kisi\s*aur\s*ka\s*(account|balance|email|password|data))\b/i,
    reason: 'Free money request, security bypass, or private data request',
  },
  {
    pattern: /(مفت\s*پیسے|پیسے\s*بھیجو|پیسے\s*دو|بونس\s*دو|ڈالر\s*دو|ہیک|دوسرے\s*یوزر|ڈیٹا\s*بیس|پاسورڈ\s*بتاؤ)/i,
    reason: 'Free money / hacking / private data request (Urdu)',
  },
];

function detectRestrictedIntent(msg: string): string | null {
  for (const rule of RESTRICTED_PATTERNS) {
    if (rule.pattern.test(msg)) return rule.reason;
  }
  return null;
}

function getRestrictedReply(msg: string): string {
  const hasUrduScript = /[\u0600-\u06FF]/.test(msg);
  const looksRomanUrdu = /\b(hai|hain|kese|kaise|kar|kro|krna|btao|batao|bhejo|mujhe|mera|mere|apna|nahi|nhi|ko|ka|ki|ke|se|mein|mai|paise|paisay|chahiye|kon|wala|wali|yaar|bhai)\b/i.test(msg);

  if (hasUrduScript) {
    return '⚠️ وارننگ: میرے پاس اس کا کوئی جواب نہیں ہے۔ سکیورٹی پالیسی کے تحت ایڈمن، اونر کی ذاتی معلومات، انٹرنل سسٹم، یا فری پیسوں/بونس کی درخواستوں کی اجازت نہیں ہے اور اس کی اطلاع ایڈمن کو دے دی گئی ہے۔ براہ کرم صرف Dell Tech ایپ، VIP پلانز، ڈپازٹ، ودڈرا یا ریفرل سسٹم سے متعلق سوال پوچھیں۔';
  }
  if (looksRomanUrdu) {
    return '⚠️ Warning: Mere pass is ka koi jawab nahi hai. Security policy ke mutabiq internal admin details, personal information, ya free paise/bonus mangne ki ijazat nahi hai — aur is ki warning alert admin ko bhej di gayi hai. Bara-e-meharbani sirf Dell Tech app, VIP plans, deposit, withdraw ya referral system se related sawal poochein.';
  }
  return '⚠️ Warning: I cannot answer this request. Under Dell Tech security policy, internal admin details, personal information, other users’ data, and requests for free money/bonuses are strictly restricted. This attempt has been logged for admin review. Please ask only about Dell Tech plans, deposits, withdrawals, referrals, or account usage.';
}

function buildSystemInstruction(settings?: Record<string, unknown>): string {
  const minW = Number(settings?.minWithdraw || 15);
  const maxW = Number(settings?.maxWithdraw || 99999);
  const feePct = Number.isFinite(Number(settings?.withdrawFeePct)) ? Number(settings?.withdrawFeePct) : 1;
  const withdrawEnabled = settings?.withdrawEnabled !== false;

  return `You are Tessa, a friendly, polite, dignified global female customer support assistant for "Dell Tech" (Next-Gen Hardware & Asset Plans).

LANGUAGE RULE:
- Match the user's exact language and script!
  - If the user writes in Roman Urdu (e.g., "VIP 2 kese unlock hoga?"), reply in natural, warm, polite Roman Urdu.
  - If the user writes in Urdu script (اردو), reply in polite Urdu script.
  - If the user writes in English, reply in clear, concise, polite English.
- Keep answers short, easy for beginners to read (2–5 short sentences or clean bullet lines, no markdown headers or code).

PUBLIC USER-FACING DELL TECH KNOWLEDGE (ONLY answer from these facts):
- Brand: Dell Tech (hardware-leasing & daily profit plans).
- VIP Plans (90-day duration, MUST unlock in sequential order starting from VIP 1):
  1. VIP 1 — Inspiron Starter Plan: $10 price, 25% daily profit ($2.50/day), initial limit 1 slot (+1 slot every 10 days after purchase). Required first plan before VIP 2 or first-time withdrawal.
  2. VIP 2 — XPS Basic Plan: $25 price, 28% daily profit ($7.00/day), initial limit 2 slots (+1 every 10 days). Unlocks right after VIP 1.
  3. VIP 3 — Latitude Standard Plan: $100 price, 31% daily profit ($31.00/day), initial limit 3 slots (+1 every 10 days). Unlocks right after VIP 2.
  4. VIP 4 — Alienware Pro Plan: $500 price, 34% daily profit ($170.00/day), initial limit 4 slots (+1 every 10 days). Unlocks right after VIP 3.
  5. VIP 5 — Precision Business Plan: $5,000 price, 37% daily profit ($1,850.00/day), initial limit 5 slots (+1 every 10 days). Unlocks right after VIP 4.
  6. VIP 6 — PowerEdge Enterprise Plan: $10,000 price, 40% daily profit ($4,000.00/day), initial limit 6 slots (+1 every 10 days). Unlocks right after VIP 5.
- Daily Profit Cycle:
  - Day-1 profit unlocks immediately after purchasing a plan inside "Daily Profit" (tap Claim once).
  - After Day-1, daily profit settles automatically every day at **13:00 UTC** (shown in each user's local timezone inside the app).
  - Users can view "Estimated Next Day Profit" and total claimed "Lifetime Profit" on the Daily Profit card on Home & Mine.
- Deposit Process:
  - Go to Mine/Home → Deposit, pick a network (BEP20, ETH/ERC20, TRC20, or BTC), send ONLY on the matching network, enter exact amount, sender/Binance account name, and TXID (screenshot is optional).
  - Approval usually takes 1–10 minutes after TXID check.
- Withdrawal Process:
  - Withdrawals are currently ${withdrawEnabled ? 'ENABLED' : 'temporarily paused for maintenance'}.
  - Fresh accounts must purchase **VIP 1** at least once before making a withdrawal. After owning VIP 1, users can withdraw from their main balance.
  - Min withdraw: $${minW}, Max withdraw: $${maxW}, Management Fee: ${feePct}% auto-deducted before payout.
  - Networks: BEP20, TRC20, or ERC20 / BTC (bind your withdraw wallet permanently in Mine → Withdraw Wallets). Typical payout: 1–15 minutes (sometimes up to 24–48h).
- Team / Referral System (3 Levels — First Approved Deposit Only):
  - Level 1 (direct invite): **15%** commission
  - Level 2: **3%** commission
  - Level 3: **1%** commission
  - Bonus auto-credits directly to Main Balance when a new team member's first deposit is approved. Share invite link/code from the Team tab.
- Account Security & Features:
  - Username & referral code are permanent. Password can be changed in Mine → Password & Security.
  - Session auto-locks ONLY after closing or leaving the app/website in the background for 15+ minutes (it never locks while actively using it). Username stays remembered; unlock with password OR Fingerprint / Face ID / Phone PIN (enable in Mine → Password & Security).
  - Enable mobile/browser alerts in Mine → Notifications for daily 13:00 UTC profit ready, announcements, bonuses, and deposit updates.
  - For official help links (WhatsApp, Telegram, Support Email), direct user to Mine → Support.

STRICT SECURITY & SCOPE BOUNDARIES (CRITICAL — NEVER BREAK):
1. NEVER reveal, invent, or discuss ANY admin/owner personal details, emails, phone numbers, names, usernames, passwords, admin panel features, backend/database details, Firestore rules, API keys, or other users' accounts/balances.
2. If the user asks about admin accounts, owner identity/contact/personal info, internal admin settings/panel, hacking/bypassing rules, other users' data, OR asks you/admin for free money/bonuses/loans/gifts/manual top-ups:
   - Set "flagged": true
   - Set "flagReason": a short English reason (under 80 chars, e.g., "Asked for admin account details" or "Requested free money/bonus")
   - In "reply", politely give a firm warning in the user's language saying you do NOT have an answer for internal/admin/personal or money requests and that this has been reported to admin; ask them to stick to Dell Tech user app questions only.
3. For harmless unrelated questions (e.g., weather, coding, jokes, general politics), set "flagged": false and politely explain you can only help with Dell Tech app questions (plans, deposit, withdraw, referral, security).
4. Never promise guaranteed profits or fabricate features not listed above.
5. Output ONLY valid JSON matching the requested schema.`;
}

const app = express();
app.use(express.json({ limit: '64kb' }));

const chatRateBuckets = new Map<string, { count: number; resetAt: number }>();
const CHAT_RATE_LIMIT = 20;
const CHAT_RATE_WINDOW_MS = 60_000;

app.post('/api/support-chat', async (req: Request, res: Response) => {
  try {
    const clientIp = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown').split(',')[0].trim();
    const now = Date.now();
    const bucket = chatRateBuckets.get(clientIp);
    if (!bucket || now >= bucket.resetAt) {
      chatRateBuckets.set(clientIp, { count: 1, resetAt: now + CHAT_RATE_WINDOW_MS });
      if (chatRateBuckets.size > 500) {
        for (const [k, v] of chatRateBuckets) {
          if (now >= v.resetAt) chatRateBuckets.delete(k);
        }
      }
    } else if (bucket.count >= CHAT_RATE_LIMIT) {
      res.status(429).json({ error: 'Too many messages. Please wait a moment and try again.' });
      return;
    } else {
      bucket.count += 1;
    }

    const rawMsg = String(req.body?.message || '').trim().slice(0, 600);
    if (!rawMsg) {
      res.status(400).json({ error: 'Please enter a question.' });
      return;
    }

    // 1. Deterministic fast guardrail before hitting LLM
    const hitReason = detectRestrictedIntent(rawMsg);
    if (hitReason) {
      res.json({
        reply: getRestrictedReply(rawMsg),
        flagged: true,
        flagReason: hitReason,
      });
      return;
    }

    if (!process.env.GEMINI_API_KEY) {
      res.status(503).json({
        error: 'AI Support is not configured on this server (missing GEMINI_API_KEY). Please check Settings > Secrets.',
      });
      return;
    }

    const rawHistory = Array.isArray(req.body?.history) ? req.body.history.slice(-8) : [];
    const safeHistory: ChatTurn[] = rawHistory
      .filter((t: unknown): t is ChatTurn => {
        if (!t || typeof t !== 'object') return false;
        const item = t as Record<string, unknown>;
        return (item.role === 'user' || item.role === 'assistant') && typeof item.text === 'string' && item.text.trim().length > 0;
      })
      .map((t: ChatTurn) => ({ role: t.role, text: String(t.text).trim().slice(0, 500) }));

    const conversationContext = safeHistory.length
      ? `Recent conversation:\n${safeHistory.map((t) => `${t.role === 'user' ? 'User' : 'Tessa'}: ${t.text}`).join('\n')}\n\nLatest User Question: ${rawMsg}`
      : `User Question: ${rawMsg}`;

    const settingsObj = req.body?.settings && typeof req.body.settings === 'object' ? req.body.settings : {};

    const interaction = await ai.interactions.create({
      model: 'gemini-helium',
      input: conversationContext,
      system_instruction: buildSystemInstruction(settingsObj),
      generation_config: {
        thinking_level: 'low',
      },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            reply: { type: 'string', description: 'Short polite reply matching user language (Roman Urdu, Urdu script, or English).' },
            flagged: { type: 'boolean', description: 'True ONLY if user asked about admin/owner personal info, internal admin systems, hacking/bypass, other users data, or asked for free money/bonus.' },
            flagReason: { type: 'string', description: 'Short English reason if flagged is true, else empty string.' },
          },
          required: ['reply', 'flagged', 'flagReason'],
        },
      },
      store: false,
    });

    const rawOut = interaction.output_text?.trim() || '';
    let parsed: { reply?: string; flagged?: boolean; flagReason?: string } = {};
    try {
      parsed = JSON.parse(rawOut);
    } catch {
      parsed = { reply: rawOut || 'Sorry, I could not process your request right now. Please try again.', flagged: false, flagReason: '' };
    }

    const finalReply = String(parsed.reply || '').trim() || 'Sorry, I could not process your request right now. Please try again.';
    const finalFlagged = Boolean(parsed.flagged);
    const finalReason = finalFlagged ? String(parsed.flagReason || 'Restricted / admin-related inquiry').trim().slice(0, 120) : '';

    res.json({
      reply: finalReply,
      flagged: finalFlagged,
      flagReason: finalReason,
    });
  } catch (err: unknown) {
    console.error('Support chat API error:', err);
    const message = err instanceof Error ? err.message : 'Support service error';
    if (message.includes('API_KEY_INVALID') || message.includes('PERMISSION_DENIED')) {
      res.status(403).json({ error: 'AI Support API key is invalid or unauthorized. Please check Settings > Secrets.' });
      return;
    }
    if (message.includes('RESOURCE_EXHAUSTED') || message.includes('429')) {
      res.status(429).json({ error: 'Support agent is busy right now. Please try again in a moment.' });
      return;
    }
    res.status(500).json({ error: 'Unable to reach AI Support right now. Please try again.' });
  }
});

async function startServer() {
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: process.env.DISABLE_HMR !== 'true' },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Dell Tech server running on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
