import { STORAGE_KEYS } from '../config/constants.js';

/**
 * Future-ready Entitlement & Quota abstraction.
 *
 * In Flow V1 (Personal Edition), enforcement is disabled (`enforced: false`),
 * so all runs and prompts are completely unlimited.
 *
 * When adding subscriptions or daily/monthly quotas in a future version:
 * 1. Set `enforced: true` or hydrate `plan` / `dailyLimit` from a license verifier.
 * 2. Implement `verifyLicense(token)` against your billing backend.
 * 3. UI & runners already gate through `checkRunEntitlement(promptCount)` and
 *    record usage via `recordRunUsage(promptCount)`.
 */

export const ENTITLEMENT_CONFIG = {
  enforced: false,
  defaultPlan: 'personal-unlimited',
  defaultDailyLimit: null, // null = unlimited
};

function todayKey() {
  return new Date().toISOString().slice(0, 10);
}

export async function getUsageMetrics() {
  const today = todayKey();
  try {
    const data = await chrome.storage.local.get(STORAGE_KEYS.USAGE_METRICS);
    const metrics = data?.[STORAGE_KEYS.USAGE_METRICS];
    if (!metrics) {
      return { date: today, usedToday: 0, totalRuns: 0, totalPrompts: 0 };
    }
    return {
      date: today,
      usedToday: metrics.date === today ? (metrics.usedToday || 0) : 0,
      totalRuns: metrics.totalRuns || 0,
      totalPrompts: metrics.totalPrompts || 0,
    };
  } catch {
    return { date: today, usedToday: 0, totalRuns: 0, totalPrompts: 0 };
  }
}

export async function recordRunUsage(promptCount = 1) {
  const current = await getUsageMetrics();
  const next = {
    date: todayKey(),
    usedToday: current.usedToday + Math.max(0, promptCount),
    totalRuns: current.totalRuns + 1,
    totalPrompts: current.totalPrompts + Math.max(0, promptCount),
  };
  try {
    await chrome.storage.local.set({ [STORAGE_KEYS.USAGE_METRICS]: next });
  } catch {
    // Non-fatal
  }
  return next;
}

export async function getEntitlementState() {
  try {
    const data = await chrome.storage.local.get(STORAGE_KEYS.ENTITLEMENT_STATE);
    const saved = data?.[STORAGE_KEYS.ENTITLEMENT_STATE];
    if (saved && typeof saved === 'object') {
      return {
        enforced: ENTITLEMENT_CONFIG.enforced,
        plan: saved.plan || ENTITLEMENT_CONFIG.defaultPlan,
        dailyLimit: saved.dailyLimit ?? ENTITLEMENT_CONFIG.defaultDailyLimit,
        licenseKey: saved.licenseKey || null,
        expiresAt: saved.expiresAt || null,
      };
    }
  } catch {
    // Ignore
  }
  return {
    enforced: ENTITLEMENT_CONFIG.enforced,
    plan: ENTITLEMENT_CONFIG.defaultPlan,
    dailyLimit: ENTITLEMENT_CONFIG.defaultDailyLimit,
    licenseKey: null,
    expiresAt: null,
  };
}

/**
 * Gate check called before dispatching jobs.
 * Always returns `{ allowed: true }` in Flow V1 unless `ENTITLEMENT_CONFIG.enforced` is enabled.
 */
export async function checkRunEntitlement(promptCount = 1) {
  const [state, metrics] = await Promise.all([getEntitlementState(), getUsageMetrics()]);
  if (!state.enforced || state.dailyLimit === null) {
    return {
      allowed: true,
      enforced: false,
      plan: state.plan,
      usedToday: metrics.usedToday,
      dailyLimit: null,
      remaining: Infinity,
    };
  }
  const remaining = Math.max(0, state.dailyLimit - metrics.usedToday);
  const allowed = promptCount <= remaining;
  return {
    allowed,
    enforced: true,
    plan: state.plan,
    usedToday: metrics.usedToday,
    dailyLimit: state.dailyLimit,
    remaining,
    reason: allowed ? null : `Daily limit reached (${metrics.usedToday}/${state.dailyLimit}).`,
  };
}

/**
 * Stub for future subscription / license verification.
 */
export async function verifyLicense(_licenseKey) {
  return {
    ok: true,
    plan: ENTITLEMENT_CONFIG.defaultPlan,
    enforced: ENTITLEMENT_CONFIG.enforced,
  };
}
