// Structured handoff packet for external AI agents / research workers.
// It composes existing engines and includes only data linked to one strategy.

import type {
  ResearchExample,
  StrategyRuleVersion,
  Trade,
  TradingRobot,
  TradingStrategy,
} from './types';
import { robotPerformance, researchCatalogStats } from './strategyManagement';
import { strategyMetrics } from './strategies';
import { createResearchAiPacket, researchFileStem } from './researchExamples';
import { tradeNetPnl } from './financialFormulas';

export interface StrategyAgentPacketInput {
  strategy: TradingStrategy;
  ruleVersions?: StrategyRuleVersion[];
  examples?: ResearchExample[];
  trades?: Trade[];
  robots?: TradingRobot[];
  generatedAt?: string;
}

export function createStrategyAgentPacket(input: StrategyAgentPacketInput) {
  const { strategy } = input;
  const generatedAt = input.generatedAt || new Date().toISOString();
  const allRules = Array.isArray(input.ruleVersions) ? input.ruleVersions : [];
  const allExamples = Array.isArray(input.examples) ? input.examples : [];
  const allTrades = Array.isArray(input.trades) ? input.trades : [];
  const allRobots = Array.isArray(input.robots) ? input.robots : [];

  const rules = allRules
    .filter((rule) => rule.strategyId === strategy.id)
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
  const examples = allExamples.filter((example) => example.strategyId === strategy.id);
  const trades = allTrades.filter((trade) => trade.strategyId === strategy.id);
  const robots = allRobots
    .filter((robot) => robot.strategyId === strategy.id)
    .map((robot) => ({
      id: robot.id,
      name: robot.name,
      status: robot.status,
      accountId: robot.accountId || null,
      capital: robot.capital,
      symbol: robot.symbol || null,
      timeframe: robot.timeframe || null,
      maxRiskPerTradePct: robot.maxRiskPerTradePct ?? null,
      maxDailyLossPct: robot.maxDailyLossPct ?? null,
      performance: robotPerformance(robot, allTrades),
    }));

  return {
    schemaVersion: 'giantrades.strategy-agent.v1',
    generatedAt,
    aiGuidance: {
      purpose: 'Help a human formalize, verify and improve one trading strategy using only point-in-time data.',
      noLookahead: true,
      preDecisionContextDefinition: 'Only fully closed bars strictly before decisionTime.',
      selectedBarsAndPostDecisionContextAreOutcomeOnly: true,
      computedMetricsAreAuthoritative: true,
      aiReportedMetricsAreUnverified: true,
      orderPlanStatus: 'proposed; annotation only; not submitted to any broker',
      requestedOutputs: [
        'Return a JSON object following giantrades.strategy-rule.v1 when proposing rule changes.',
        'Separate observed facts, hypotheses, parameter assumptions and missing data.',
        'Report sample size, win rate, avg R, profit factor, expectancy and costs; never claim validated edge without out-of-sample tests.',
        'Flag lookahead, selection bias, overfitting, missing losers/breakevens/opportunities and ambiguous rules.',
        'Propose deterministic conditions, invalidation, stop logic, targets and risk limits that can be backtested.',
        'Never imply that the AI itself sends orders or changes production rules without human approval.',
      ],
    },
    strategy: {
      id: strategy.id,
      name: strategy.name,
      status: strategy.status,
      description: strategy.description || '',
      thesis: strategy.thesis || '',
      rules: strategy.rules || '',
      timeframe: strategy.timeframe || '',
      symbols: strategy.symbols || [],
      tags: strategy.tags || [],
      aiReview: strategy.aiReview || '',
      aiReportedMetrics: strategy.aiReportedMetrics || null,
      createdAt: strategy.createdAt,
    },
    computedMetrics: strategyMetrics(strategy.id, allTrades),
    catalogStats: researchCatalogStats(allExamples, strategy.id),
    ruleVersions: rules,
    robots,
    trades: trades.map((trade) => ({
      id: trade.id,
      symbol: trade.symbol,
      direction: trade.direction,
      qty: trade.qty,
      entryPrice: trade.entryPrice,
      exitPrice: trade.exitPrice ?? null,
      entryDatetime: trade.entryDatetime,
      exitDatetime: trade.exitDatetime ?? null,
      resultNet: trade.resultNet,
      resultR: trade.resultR ?? null,
      netPnl: tradeNetPnl(trade),
      stopPrice: trade.stopPrice ?? null,
      takePrice: trade.takePrice ?? null,
      robotId: trade.robotId ?? null,
      strategyVersion: trade.strategyVersion ?? null,
      tags: trade.tags || [],
      notes: trade.notes || '',
      source: trade.source,
    })),
    researchExamples: examples.map((example) => createResearchAiPacket(
      example,
      example.chartImageDataUrl ? `${researchFileStem(example)}.jpg` : null,
      generatedAt,
    )),
    dataInventory: {
      ruleVersions: rules.length,
      researchExamples: examples.length,
      trades: trades.length,
      robots: robots.length,
      hasChartImages: examples.filter((example) => Boolean(example.chartImageDataUrl)).length,
    },
  };
}

export type StrategyAgentPacket = ReturnType<typeof createStrategyAgentPacket>;
