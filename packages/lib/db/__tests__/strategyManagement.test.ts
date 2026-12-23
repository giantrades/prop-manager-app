import { describe, expect, it } from 'vitest';
import { MemoryDbAdapter, createMemoryBackend } from '../adapter';
import { DataService } from '../DataService';
import { EventBus } from '../events';
import {
  deleteRobotClean,
  deleteTradingStrategyClean,
  researchCatalogStats,
  robotPerformance,
} from '../strategyManagement';
import { strategyMetrics } from '../strategies';
import type { ResearchExample, Trade, TradingRobot, TradingStrategy } from '../types';

function makeService() {
  const adapter = new MemoryDbAdapter(createMemoryBackend());
  const ds = new DataService({ adapter, deviceId: 'dev-strategy-test', bus: new EventBus(), channel: null });
  return { ds };
}

function trade(overrides: Partial<Trade> = {}): Trade {
  return {
    id: 't-1', strategyId: 'st-1', robotId: 'rb-1', accountId: 'a1', symbol: '/MGCG27:XCEC', direction: 'long',
    entryDatetime: '2026-01-01T10:00:00Z', exitDatetime: '2026-01-01T11:00:00Z',
    qty: 1, entryPrice: 100, exitPrice: 110, commission: 0, swap: 0, rebate: 0, fees: 0,
    source: 'manual', resultNet: 10, resultR: 2, ...overrides,
  } as Trade;
}

function example(id: string, outcome: ResearchExample['outcome'], strategyId?: string): ResearchExample {
  return {
    id, outcome, strategyId, symbol: '/MGCG27:XCEC', timeframe: '5m', direction: 'long',
    decisionTime: '2026-01-01T10:00:00Z', selectedFrom: '2026-01-01T10:00:00Z', selectedTo: '2026-01-01T10:10:00Z',
    contextFrom: '2026-01-01T09:00:00Z', contextTo: '2026-01-01T10:20:00Z',
    preDecisionContext: [], selectedBars: [], postDecisionContext: [], loadedBarCount: 0,
    dataSource: 'quantower', createdAt: '2026-01-01T10:00:00Z',
  } as ResearchExample;
}

function robot(overrides: Partial<TradingRobot> = {}): TradingRobot {
  return {
    id: 'rb-1', name: 'Robô MGC', strategyId: 'st-1', capital: 1000, status: 'paper',
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', deviceId: 'dev', version: 0,
    ...overrides,
  } as TradingRobot;
}

function strategy(overrides: Partial<TradingStrategy> = {}): TradingStrategy {
  return {
    id: 'st-1', name: 'Rompimento MGC', status: 'research',
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', deviceId: 'dev', version: 0,
    ...overrides,
  } as TradingStrategy;
}

describe('strategy & robot entities', () => {
  it('persists strategies and robots in local stores', async () => {
    const { ds } = makeService();
    await ds.strategies.put(strategy());
    await ds.robots.put(robot());
    expect((await ds.strategies.byStatus('research')).map((s) => s.id)).toEqual(['st-1']);
    expect((await ds.robots.byStrategy('st-1')).map((r) => r.id)).toEqual(['rb-1']);
    expect((await ds.robots.list())[0].capital).toBe(1000);
  });

  it('computes catalog stats from research labels, excluding breakeven from win rate', () => {
    const examples = [
      example('e1', 'winner', 'st-1'),
      example('e2', 'winner', 'st-1'),
      example('e3', 'loser', 'st-1'),
      example('e4', 'breakeven', 'st-1'),
      example('e5', 'opportunity', 'st-1'),
      example('e6', 'rejected', 'st-2'),
    ];
    const stats = researchCatalogStats(examples, 'st-1');
    expect(stats.total).toBe(5);
    expect(stats.winners).toBe(2);
    expect(stats.losers).toBe(1);
    expect(stats.breakeven).toBe(1);
    expect(stats.opportunities).toBe(1);
    expect(stats.winRate).toBeCloseTo(2 / 3, 4);
    expect(researchCatalogStats(examples).total).toBe(6);
  });

  it('derives robot results from linked trades using the existing strategy metrics', () => {
    const trades = [
      trade({ id: 'a', resultNet: 10, resultR: 2 }),
      trade({ id: 'b', resultNet: -5, resultR: -1 }),
      trade({ id: 'c', resultNet: 999, robotId: 'other-robot' }),
    ];
    const perf = robotPerformance(robot(), trades);
    expect(perf.n).toBe(2);
    expect(perf.winRate).toBeCloseTo(0.5, 4);
    expect(perf.avgR).toBeCloseTo(0.5, 4);
    expect(perf.profitFactor).toBe(2);
    expect(perf.realizedPnL).toBe(5);
    expect(perf.returnPct).toBeCloseTo(0.005, 5);
    // Same subset through the strategy engine gives identical values.
    const viaEngine = strategyMetrics('st-1', trades);
    expect(viaEngine.n).toBe(3);
    expect(viaEngine.winRate).toBeCloseTo(2 / 3, 4);
  });

  it('deletes a strategy without orphaning trades, examples or robots', async () => {
    const { ds } = makeService();
    await ds.strategies.put(strategy());
    await ds.trades.bulkPut([
      trade({ id: 'a', strategyId: 'st-1' }),
      trade({ id: 'b', strategyId: 'st-2' }),
    ]);
    await ds.researchExamples.put(example('e1', 'winner', 'st-1'));
    await ds.robots.put(robot({ id: 'rb-1', strategyId: 'st-1' }));
    await ds.robots.put(robot({ id: 'rb-2', strategyId: 'st-2' }));
    await ds.strategyRules.put({
      id: 'rule-1', strategyId: 'st-1', ruleVersion: 'v1', status: 'draft', source: 'manual',
      spec: { dataset: {}, entry: { direction: 'long', conditions: ['cond'] }, parameters: {}, stop: { type: 'other' }, targets: [{ type: 'other' }], risk: {}, costs: {} },
      createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', deviceId: 'dev', version: 0,
    });
    await ds.strategyRules.put({
      id: 'rule-2', strategyId: 'st-2', ruleVersion: 'v1', status: 'draft', source: 'manual',
      spec: { dataset: {}, entry: { direction: 'long', conditions: ['cond'] }, parameters: {}, stop: { type: 'other' }, targets: [{ type: 'other' }], risk: {}, costs: {} },
      createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', deviceId: 'dev', version: 0,
    });

    const result = await deleteTradingStrategyClean(ds, 'st-1');
    expect(result.unlinkedTrades).toEqual(['a']);
    expect(result.unlinkedExamples).toEqual(['e1']);
    expect(result.unlinkedRobots).toEqual(['rb-1']);
    expect(result.removedRules).toEqual(['rule-1']);
    expect(await ds.strategyRules.get('rule-1')).toBeUndefined();
    expect(await ds.strategyRules.get('rule-2')).toBeDefined();

    expect((await ds.trades.get('a'))?.strategyId).toBeUndefined();
    expect((await ds.trades.get('b'))?.strategyId).toBe('st-2');
    expect((await ds.researchExamples.get('e1'))?.strategyId).toBeUndefined();
    expect((await ds.robots.get('rb-1'))?.strategyId).toBeUndefined();
    expect((await ds.robots.get('rb-2'))?.strategyId).toBe('st-2');
    expect(await ds.strategies.get('st-1')).toBeUndefined();
  });

  it('deletes a robot and unlinks its trades', async () => {
    const { ds } = makeService();
    await ds.robots.put(robot({ id: 'rb-1' }));
    await ds.robots.put(robot({ id: 'rb-2' }));
    await ds.trades.bulkPut([
      trade({ id: 'a', robotId: 'rb-1' }),
      trade({ id: 'b', robotId: 'rb-2' }),
    ]);
    const result = await deleteRobotClean(ds, 'rb-1');
    expect(result.unlinkedTrades).toEqual(['a']);
    expect((await ds.trades.get('a'))?.robotId).toBeUndefined();
    expect((await ds.trades.get('b'))?.robotId).toBe('rb-2');
    expect(await ds.robots.get('rb-1')).toBeUndefined();
    expect(await ds.robots.get('rb-2')).toBeDefined();
  });
});
