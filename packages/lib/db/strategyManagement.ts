// First-class strategy & robot management on top of the existing metric engine.
// Formulas are NEVER duplicated here: trades reuse strategies.ts / financialFormulas.ts.
// Strategies and robots are local-only stores (backup included, Supabase sync not wired yet).

import type { DataService } from './DataService';
import type { ResearchExample, TradingRobot, Trade } from './types';
import { deleteStrategyClean, tradeSubsetMetrics, type StrategyMetrics } from './strategies';

export interface ResearchCatalogStats {
  total: number;
  winners: number;
  losers: number;
  breakeven: number;
  opportunities: number;
  rejected: number;
  unreviewed: number;
  /** Catalog labels only: winners / (winners + losers), breakeven excluded (FINANCIAL_FORMULAS.md). */
  winRate: number | null;
}

export function researchCatalogStats(
  examples: ResearchExample[],
  strategyId?: string,
): ResearchCatalogStats {
  const subset = (examples || []).filter((item) => !strategyId || item.strategyId === strategyId);
  const count = (outcome: ResearchExample['outcome']) => subset.filter((item) => item.outcome === outcome).length;
  const winners = count('winner');
  const losers = count('loser');
  const decided = winners + losers;
  return {
    total: subset.length,
    winners,
    losers,
    breakeven: count('breakeven'),
    opportunities: count('opportunity'),
    rejected: count('rejected'),
    unreviewed: count('unreviewed'),
    winRate: decided > 0 ? winners / decided : null,
  };
}

export interface RobotPerformance extends StrategyMetrics {
  robotId: string;
  realizedPnL: number;
  capital: number;
  returnPct: number | null;
}

export function robotPerformance(robot: TradingRobot, trades: Trade[]): RobotPerformance {
  const subset = (trades || []).filter((trade) => trade.robotId === robot.id);
  const metrics = tradeSubsetMetrics(robot.id, subset);
  const realizedPnL = Number(metrics.weightedPnL.toFixed(2));
  const capital = Number(robot.capital) || 0;
  return {
    ...metrics,
    robotId: robot.id,
    realizedPnL,
    capital,
    returnPct: capital > 0 ? Number((realizedPnL / capital).toFixed(4)) : null,
  };
}

/** Delete a strategy and unlink trades, research examples and robots (no orphans). */
export async function deleteTradingStrategyClean(
  ds: DataService,
  strategyId: string,
): Promise<{ unlinkedTrades: string[]; unlinkedExamples: string[]; unlinkedRobots: string[]; removedRules: string[] }> {
  const { unlinkedTrades } = await deleteStrategyClean(ds, strategyId);

  const unlinkedExamples: string[] = [];
  for (const example of await ds.researchExamples.list()) {
    if (example.strategyId !== strategyId) continue;
    await ds.researchExamples.put({ ...example, strategyId: undefined }, { source: 'local', emitChange: false });
    unlinkedExamples.push(example.id);
  }

  const unlinkedRobots: string[] = [];
  for (const robot of await ds.robots.list()) {
    if (robot.strategyId !== strategyId) continue;
    await ds.robots.put({ ...robot, strategyId: undefined }, { source: 'local', emitChange: false });
    unlinkedRobots.push(robot.id);
  }

  const removedRules: string[] = [];
  for (const rule of await ds.strategyRules.list()) {
    if (rule.strategyId !== strategyId) continue;
    await ds.strategyRules.remove(rule.id, { source: 'local', emitChange: false });
    removedRules.push(rule.id);
  }

  await ds.strategies.remove(strategyId, { source: 'local', emitChange: false });
  return { unlinkedTrades, unlinkedExamples, unlinkedRobots, removedRules };
}

/** Delete a robot and unlink its trades (robotId -> undefined). */
export async function deleteRobotClean(
  ds: DataService,
  robotId: string,
): Promise<{ unlinkedTrades: string[] }> {
  const unlinkedTrades: string[] = [];
  for (const trade of await ds.trades.list()) {
    if (trade.robotId !== robotId) continue;
    await ds.trades.put({ ...trade, robotId: undefined }, { source: 'local', emitChange: false });
    unlinkedTrades.push(trade.id);
  }
  await ds.robots.remove(robotId, { source: 'local', emitChange: false });
  return { unlinkedTrades };
}
