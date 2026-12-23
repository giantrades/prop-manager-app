// Helpers for importing giantrades.backtest-report.v1, computing planned R:R
// and collecting human validation of simulated trades into a feedback packet for AI.

import type {
  BacktestReport,
  BacktestReportTrade,
  BacktestReviewDecision,
  BacktestRunReview,
  BacktestTradeReview,
  TradingStrategy,
} from './types';

export const BACKTEST_REPORT_SCHEMA = 'giantrades.backtest-report.v1';
export const BACKTEST_FEEDBACK_SCHEMA = 'giantrades.backtest-review.v1';

export interface ParsedBacktestReport {
  ok: boolean;
  report: BacktestReport | null;
  errors: string[];
}

export function parseBacktestReportJson(text: string): ParsedBacktestReport {
  let raw = String(text || '').trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  if (fenced) raw = fenced[1].trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (firstError) {
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start < 0 || end <= start) {
      return { ok: false, report: null, errors: [`JSON inválido: ${firstError instanceof Error ? firstError.message : String(firstError)}`] };
    }
    try {
      parsed = JSON.parse(raw.slice(start, end + 1));
    } catch {
      return { ok: false, report: null, errors: ['JSON inválido.'] };
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, report: null, errors: ['Relatório precisa ser um objeto JSON.'] };
  }
  const report = parsed as BacktestReport;
  const errors: string[] = [];
  if (report.schemaVersion !== BACKTEST_REPORT_SCHEMA) {
    errors.push(`schemaVersion deve ser ${BACKTEST_REPORT_SCHEMA}.`);
  }
  if (!Array.isArray(report.trades)) errors.push('trades precisa ser uma lista.');
  if (!report.metrics || typeof report.metrics !== 'object') errors.push('metrics ausente.');
  if (errors.length) return { ok: false, report: null, errors };
  return { ok: true, report, errors: [] };
}

export function tradeKey(trade: BacktestReportTrade, index: number): string {
  return `${trade.signalAt || ''}|${trade.entryAt || ''}|${trade.direction || ''}|${index}`;
}

export function getTradeReview(
  run: Pick<BacktestRunReview, 'reviews'>,
  trade: BacktestReportTrade,
  index: number,
): BacktestTradeReview {
  const existing = run.reviews?.[tradeKey(trade, index)];
  return existing || { decision: 'unreviewed' };
}

export function updateTradeReview(
  run: BacktestRunReview,
  key: string,
  patch: Partial<BacktestTradeReview>,
): BacktestRunReview {
  const previous = run.reviews?.[key] || { decision: 'unreviewed' as BacktestReviewDecision };
  const decision = patch.decision ?? previous.decision;
  const notes = patch.notes !== undefined ? patch.notes : previous.notes;
  return {
    ...run,
    reviews: {
      ...(run.reviews || {}),
      [key]: {
        decision,
        ...(notes ? { notes } : {}),
        reviewedAt: new Date().toISOString(),
      },
    },
  };
}

export interface PlannedTradeRr {
  risk: number;
  targets: Array<{ price: number; fraction: number; rr: number | null }>;
  maxR: number | null;
  weightedR: number | null;
}

export function plannedTradeRr(trade: BacktestReportTrade): PlannedTradeRr {
  const entry = Number(trade.entryPrice);
  const stop = Number(trade.stopPrice);
  const sign = trade.direction === 'short' ? -1 : 1;
  const risk = Number.isFinite(entry) && Number.isFinite(stop) ? Math.abs(entry - stop) : NaN;
  const targets = Array.isArray(trade.targets) ? trade.targets : [];
  const fractionsRaw = targets.map((target) => Number(target.fraction));
  const knownSum = fractionsRaw.filter((value) => Number.isFinite(value)).reduce((sum, value) => sum + value, 0);
  const normalized = targets.map((target, index) => {
    const price = Number(target.price);
    const fraction = Number.isFinite(fractionsRaw[index])
      ? fractionsRaw[index]
      : targets.length > 0 && knownSum < 1
        ? (1 - knownSum) / Math.max(1, targets.length)
        : 1 / Math.max(1, targets.length);
    const rr = Number.isFinite(risk) && risk > 0 && Number.isFinite(price)
      ? Number((((price - entry) * sign) / risk).toFixed(4))
      : null;
    return { price, fraction, rr };
  });
  const validRr = normalized.map((item) => item.rr).filter((value): value is number => value != null);
  const maxR = validRr.length ? Math.max(...validRr) : null;
  const weightedR = normalized.every((item) => item.rr != null)
    ? Number(normalized.reduce((sum, item) => sum + item.rr * item.fraction, 0).toFixed(4))
    : null;
  return { risk: Number.isFinite(risk) ? risk : 0, targets: normalized, maxR, weightedR };
}

export interface BacktestReviewSummary {
  total: number;
  accepted: number;
  rejected: number;
  needsAdjustment: number;
  unreviewed: number;
  reviewed: number;
  avgRAccepted: number | null;
  avgRRejected: number | null;
}

export function summarizeBacktestReviews(run: Pick<BacktestRunReview, 'report' | 'reviews'>): BacktestReviewSummary {
  const trades = Array.isArray(run.report?.trades) ? run.report.trades : [];
  const counts: Record<BacktestReviewDecision, number> = {
    accepted: 0, rejected: 0, needs_adjustment: 0, unreviewed: 0,
  };
  const acceptedR: number[] = [];
  const rejectedR: number[] = [];
  trades.forEach((trade, index) => {
    const review = getTradeReview(run, trade, index);
    const decision = review.decision in counts ? review.decision : 'unreviewed';
    counts[decision] += 1;
    if (Number.isFinite(Number(trade.resultR))) {
      if (decision === 'accepted') acceptedR.push(Number(trade.resultR));
      if (decision === 'rejected') rejectedR.push(Number(trade.resultR));
    }
  });
  const reviewed = counts.accepted + counts.rejected + counts.needs_adjustment;
  const avg = (values: number[]) => (values.length ? Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(4)) : null);
  return {
    total: trades.length,
    accepted: counts.accepted,
    rejected: counts.rejected,
    needsAdjustment: counts.needs_adjustment,
    unreviewed: counts.unreviewed,
    reviewed,
    avgRAccepted: avg(acceptedR),
    avgRRejected: avg(rejectedR),
  };
}

export function createBacktestFeedbackPacket(
  run: BacktestRunReview,
  strategy?: Pick<TradingStrategy, 'id' | 'name'> | null,
  generatedAt = new Date().toISOString(),
) {
  const trades = Array.isArray(run.report?.trades) ? run.report.trades : [];
  const reviewSummary = summarizeBacktestReviews(run);
  return {
    schemaVersion: BACKTEST_FEEDBACK_SCHEMA,
    generatedAt,
    strategy: strategy ? { id: strategy.id, name: strategy.name } : { id: run.strategyId || null, name: '' },
    run: {
      id: run.id,
      ruleVersion: run.ruleVersion,
      engineVersion: run.report?.engineVersion || run.engineVersion || null,
      generatedAt: run.report?.generatedAt || run.importedAt,
      symbol: run.symbol || null,
      timeframe: run.timeframe || null,
      dataset: run.report?.dataset || null,
      options: run.report?.options || null,
    },
    rule: run.report?.rule || null,
    metrics: run.report?.metrics || {},
    reviewSummary,
    trades: trades.map((trade, index) => {
      const key = tradeKey(trade, index);
      const review = getTradeReview(run, trade, index);
      return {
        index,
        key,
        signalAt: trade.signalAt || null,
        entryAt: trade.entryAt || null,
        exitAt: trade.exitAt || null,
        direction: trade.direction,
        entryPrice: trade.entryPrice,
        stopPrice: trade.stopPrice,
        targets: trade.targets || [],
        plannedRr: plannedTradeRr(trade),
        exitPrice: trade.exitPrice ?? null,
        resultNet: trade.resultNet ?? null,
        resultR: trade.resultR ?? null,
        exitReason: trade.exitReason || null,
        barsHeld: trade.barsHeld ?? null,
        review: { decision: review.decision, notes: review.notes || '', reviewedAt: review.reviewedAt || null },
      };
    }),
    aiGuidance: {
      purpose: 'Refine a deterministic strategy rule using human validation of simulated backtest trades.',
      noLookahead: true,
      humanAcceptedMeans: 'The trade setup and levels make sense for the intended operational style; not proof of edge.',
      humanRejectedMeans: 'The setup does not fit the operational intent, even if it won or lost; explain and propose rule filters.',
      needsAdjustmentMeans: 'Partially useful; identify which entry/stop/target/risk condition should be tightened.',
      requestedOutputs: [
        'Summarize patterns in accepted vs rejected trades, including result R but never claiming edge from this sample alone.',
        'Propose a new giantrades.strategy-rule.v1 draft with explicit deterministic condition changes and parameters.',
        'Distinguish rule-logic mismatches, data quality issues, costs, and small-sample noise.',
        'Flag overfitting risk; require walk-forward/out-of-sample validation before paper/live automation.',
      ],
    },
  };
}
