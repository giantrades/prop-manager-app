import { describe, expect, it } from 'vitest';
import { MemoryDbAdapter, createMemoryBackend } from '../adapter';
import { DataService } from '../DataService';
import { EventBus } from '../events';
import {
  createBacktestFeedbackPacket,
  parseBacktestReportJson,
  plannedTradeRr,
  summarizeBacktestReviews,
  tradeKey,
  updateTradeReview,
} from '../backtestReviews';
import type { BacktestReport, BacktestRunReview } from '../types';

function report(overrides: Partial<BacktestReport> = {}): BacktestReport {
  return {
    schemaVersion: 'giantrades.backtest-report.v1',
    engineVersion: 'python-engine-0.1.0',
    generatedAt: '2026-12-19T00:00:00Z',
    rule: {
      ruleVersion: 'v1',
      label: 'Teste',
      spec: {
        dataset: { symbol: 'XAUUSD', timeframe: '5m' },
        entry: { direction: 'long', conditions: ['close > open'] },
        stop: { type: 'fixed', value: 2 },
        targets: [{ type: 'rMultiple', value: 1.5, fraction: 0.5 }, { type: 'rMultiple', value: 2.5, fraction: 0.5 }],
      },
    },
    dataset: { bars: 100, from: '2026-12-01T00:00:00Z', to: '2026-12-02T00:00:00Z' },
    metrics: { n: 2, winRate: 0.5, avgR: 0, profitFactor: 1 },
    trades: [
      {
        signalAt: '2026-12-01T10:00:00Z', entryAt: '2026-12-01T10:05:00Z', exitAt: '2026-12-01T10:20:00Z',
        direction: 'long', entryPrice: 100, stopPrice: 98,
        targets: [{ price: 103, fraction: 0.5, type: 'rMultiple' }, { price: 105, fraction: 0.5, type: 'rMultiple' }],
        exitReason: 'targets', resultNet: 2, resultR: 1,
      },
      {
        signalAt: '2026-12-01T11:00:00Z', entryAt: '2026-12-01T11:05:00Z', exitAt: '2026-12-01T11:15:00Z',
        direction: 'long', entryPrice: 100, stopPrice: 98,
        targets: [{ price: 103, fraction: 0.5, type: 'rMultiple' }, { price: 105, fraction: 0.5, type: 'rMultiple' }],
        exitReason: 'stop', resultNet: -2, resultR: -1,
      },
    ],
    ...overrides,
  };
}

function run(overrides: Partial<BacktestRunReview> = {}): BacktestRunReview {
  return {
    id: 'bt-1', strategyId: 'st-1', ruleVersion: 'v1', schemaVersion: 'giantrades.backtest-report.v1',
    symbol: 'XAUUSD', timeframe: '5m', report: report(), reviews: {}, importedAt: '2026-12-19T00:00:00Z',
    createdAt: '2026-12-19T00:00:00Z', updatedAt: '2026-12-19T00:00:00Z', deviceId: 'test', version: 1,
    ...overrides,
  } as BacktestRunReview;
}

describe('backtest review helpers', () => {
  it('parses markdown-wrapped backtest reports and rejects wrong schema', () => {
    const wrapped = '```json\n' + JSON.stringify(report()) + '\n```';
    const parsed = parseBacktestReportJson(wrapped);
    expect(parsed.ok).toBe(true);
    expect(parsed.report?.trades).toHaveLength(2);
    expect(parseBacktestReportJson(JSON.stringify({ schemaVersion: 'x' })).ok).toBe(false);
    expect(parseBacktestReportJson('not json').ok).toBe(false);
  });

  it('computes planned R:R targets and weighted R', () => {
    const rr = plannedTradeRr(report().trades![0]);
    expect(rr.risk).toBe(2);
    expect(rr.targets.map((item) => item.rr)).toEqual([1.5, 2.5]);
    expect(rr.maxR).toBe(2.5);
    expect(rr.weightedR).toBe(2);
  });

  it('tracks human review decisions and summary counts', () => {
    const original = run();
    const k0 = tradeKey(original.report.trades![0], 0);
    const k1 = tradeKey(original.report.trades![1], 1);
    let next = updateTradeReview(original, k0, { decision: 'accepted', notes: 'Entrada fez sentido.' });
    next = updateTradeReview(next, k1, { decision: 'rejected', notes: 'Stop apertado demais.' });
    const summary = summarizeBacktestReviews(next);
    expect(summary.total).toBe(2);
    expect(summary.accepted).toBe(1);
    expect(summary.rejected).toBe(1);
    expect(summary.unreviewed).toBe(0);
    expect(summary.avgRAccepted).toBe(1);
    expect(summary.avgRRejected).toBe(-1);
    const packet = createBacktestFeedbackPacket(next, { id: 'st-1', name: 'Setup' });
    expect(packet.schemaVersion).toBe('giantrades.backtest-review.v1');
    expect(packet.trades[0].review.decision).toBe('accepted');
    expect(packet.trades[1].review.notes).toContain('Stop apertado');
    expect(packet.aiGuidance.noLookahead).toBe(true);
  });

  it('persists imported backtest runs in local app-db store', async () => {
    const adapter = new MemoryDbAdapter(createMemoryBackend());
    const ds = new DataService({ adapter, deviceId: 'test', bus: new EventBus(), channel: null });
    await ds.backtestRuns.put(run());
    expect((await ds.backtestRuns.byStrategy('st-1')).map((item) => item.id)).toEqual(['bt-1']);
    ds.disposeBroadcast();
  });
});
