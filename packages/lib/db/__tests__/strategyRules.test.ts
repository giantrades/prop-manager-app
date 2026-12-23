import { describe, expect, it } from 'vitest';
import {
  createStrategyRuleTemplate,
  nextRuleVersion,
  parseStrategyRuleJson,
  pickCurrentRuleVersion,
  validateStrategyRuleSpec,
} from '../strategyRules';
import { createStrategyAgentPacket } from '../strategyAgent';
import { createRobotExecutionConfig } from '../automationConfig';
import { MemoryDbAdapter, createMemoryBackend } from '../adapter';
import { DataService } from '../DataService';
import { EventBus } from '../events';
import type {
  ResearchExample,
  StrategyRuleVersion,
  Trade,
  TradingRobot,
  TradingStrategy,
} from '../types';

function strategy(overrides: Partial<TradingStrategy> = {}): TradingStrategy {
  return {
    id: 'st-1',
    name: 'Rompimento MGC',
    status: 'research',
    timeframe: '5m',
    symbols: ['/MGCG27:XCEC'],
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    deviceId: 'test',
    version: 0,
    ...overrides,
  } as TradingStrategy;
}

function rule(overrides: Partial<StrategyRuleVersion> = {}): StrategyRuleVersion {
  return {
    id: 'rule-1',
    strategyId: 'st-1',
    ruleVersion: 'v1',
    status: 'draft',
    source: 'ai_import',
    spec: validateStrategyRuleSpec(createStrategyRuleTemplate(strategy())).spec as never,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    deviceId: 'test',
    version: 0,
    ...overrides,
  } as StrategyRuleVersion;
}

function example(overrides: Partial<ResearchExample> = {}): ResearchExample {
  return {
    id: 'ex-1', strategyId: 'st-1', outcome: 'winner', symbol: '/MGCG27:XCEC', timeframe: '5m',
    direction: 'long', decisionTime: '2026-01-01T10:00:00Z', selectedFrom: '2026-01-01T10:00:00Z',
    selectedTo: '2026-01-01T10:10:00Z', contextFrom: '2026-01-01T09:00:00Z', contextTo: '2026-01-01T10:20:00Z',
    preDecisionContext: [], selectedBars: [], postDecisionContext: [], loadedBarCount: 0,
    dataSource: 'quantower', createdAt: '2026-01-01T10:00:00Z',
    updatedAt: '2026-01-01T10:00:00Z', deviceId: 'test', version: 0,
    ...overrides,
  } as ResearchExample;
}

function trade(overrides: Partial<Trade> = {}): Trade {
  return {
    id: 't-1', strategyId: 'st-1', robotId: 'rb-1', symbol: '/MGCG27:XCEC', direction: 'long',
    entryDatetime: '2026-01-01T10:00:00Z', exitDatetime: '2026-01-01T11:00:00Z',
    qty: 1, entryPrice: 100, exitPrice: 110, commission: 0, swap: 0, rebate: 0, fees: 0,
    source: 'manual', resultNet: 10, resultR: 2,
    updatedAt: '2026-01-01T10:00:00Z', deviceId: 'test', version: 0,
    ...overrides,
  } as Trade;
}

function robot(overrides: Partial<TradingRobot> = {}): TradingRobot {
  return {
    id: 'rb-1', name: 'Robô MGC', strategyId: 'st-1', capital: 1000, status: 'paper',
    createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z', deviceId: 'test', version: 0,
    ...overrides,
  } as TradingRobot;
}

describe('strategy rule contract — validation and versions', () => {
  it('accepts the generated template and normalizes fields', () => {
    const raw = createStrategyRuleTemplate(strategy());
    const result = validateStrategyRuleSpec(raw);
    expect(result.ok).toBe(true);
    expect(result.spec?.dataset.symbol).toBe('/MGCG27:XCEC');
    expect(result.spec?.entry.conditions.length).toBe(2);
    expect(result.spec?.entry.conditions[0]).toBe('close > sma(close, 20)');
    expect(result.spec?.targets.length).toBe(2);
    expect(result.spec?.risk.riskPerTradePct).toBe(0.5);
  });

  it('rejects malformed JSON and missing required sections', () => {
    expect(parseStrategyRuleJson('{oops').ok).toBe(false);
    const noConditions = { ...createStrategyRuleTemplate(), entry: { direction: 'long', conditions: [] } };
    const noTargets = { ...createStrategyRuleTemplate(), targets: [] };
    expect(validateStrategyRuleSpec(noConditions).errors.join(' ')).toContain('entry.conditions');
    expect(validateStrategyRuleSpec(noTargets).errors.join(' ')).toContain('targets');
  });

  it('parses wrapper JSON returned by an AI with metadata', () => {
    const wrapped = {
      schemaVersion: 'giantrades.strategy-rule.v1',
      version: 'v3',
      label: 'Filtro de sessão',
      aiNotes: 'Hipótese para teste',
      spec: createStrategyRuleTemplate(strategy()),
    };
    const parsed = parseStrategyRuleJson(JSON.stringify(wrapped));
    expect(parsed.ok).toBe(true);
    expect(parsed.version).toBe('v3');
    expect(parsed.label).toBe('Filtro de sessão');
    expect(parsed.aiNotes).toBe('Hipótese para teste');
  });

  it('extracts JSON from markdown code fences / surrounding AI prose', () => {
    const body = JSON.stringify({ version: 'v2', spec: createStrategyRuleTemplate(strategy()) }, null, 2);
    const fenced = parseStrategyRuleJson(`Aqui está a regra:\n\n\`\`\`json\n${body}\n\`\`\`\n\nQualquer dúvida, avise.`);
    expect(fenced.ok).toBe(true);
    expect(fenced.version).toBe('v2');
    const prose = parseStrategyRuleJson(`Segue a sugestão: ${JSON.stringify({ spec: createStrategyRuleTemplate(strategy()) })} fim.`);
    expect(prose.ok).toBe(true);
  });

  it('increments versions and picks validated versions first', () => {
    const rules = [
      rule({ id: 'r1', ruleVersion: 'v1', status: 'draft' }),
      rule({ id: 'r2', ruleVersion: 'v2', status: 'validated', approvedAt: '2026-02-01T00:00:00Z' }),
      rule({ id: 'r3', ruleVersion: 'v4', status: 'draft' }),
    ];
    expect(nextRuleVersion(rules, 'st-1')).toBe('v5');
    expect(nextRuleVersion([], 'st-1')).toBe('v1');
    expect(pickCurrentRuleVersion(rules)?.id).toBe('r2');
  });

  it('persists rule versions and returns them by strategy', async () => {
    const adapter = new MemoryDbAdapter(createMemoryBackend());
    const ds = new DataService({ adapter, deviceId: 'test', bus: new EventBus(), channel: null });
    await ds.strategyRules.put(rule());
    expect((await ds.strategyRules.byStrategy('st-1')).map((r) => r.ruleVersion)).toEqual(['v1']);
    ds.disposeBroadcast();
  });
});

describe('strategy agent packet', () => {
  it('composes strategy, rules, examples, trades, robots and computed metrics', () => {
    const packet = createStrategyAgentPacket({
      strategy: strategy(),
      ruleVersions: [rule({ status: 'validated', approvedAt: '2026-01-02T00:00:00Z' })],
      examples: [example()],
      trades: [trade()],
      robots: [robot()],
      generatedAt: '2026-01-03T00:00:00Z',
    });
    expect(packet.schemaVersion).toBe('giantrades.strategy-agent.v1');
    expect(packet.strategy.name).toBe('Rompimento MGC');
    expect(packet.ruleVersions).toHaveLength(1);
    expect(packet.researchExamples).toHaveLength(1);
    expect(packet.trades[0].netPnl).toBe(10);
    expect(packet.computedMetrics.n).toBe(1);
    expect(packet.catalogStats.winRate).toBe(1);
    expect(packet.robots[0].performance.realizedPnL).toBe(10);
    expect(packet.robots[0].performance.returnPct).toBeCloseTo(0.01, 5);
    expect(packet.dataInventory).toEqual({ ruleVersions: 1, researchExamples: 1, trades: 1, robots: 1, hasChartImages: 0 });
    expect(packet.aiGuidance.noLookahead).toBe(true);
  });

  it('exports Python robot config with readiness flags and never carries credentials', () => {
    const ready = createRobotExecutionConfig({
      robot: robot({ accountId: 'acc-1' }),
      strategy: strategy(),
      ruleVersion: rule({ status: 'validated', approvedAt: '2026-01-02T00:00:00Z' }),
      account: { id: 'acc-1', name: 'Conta Paper', kind: 'prop', currency: 'USD' } as never,
      generatedAt: '2026-01-03T00:00:00Z',
    });
    expect(ready.schemaVersion).toBe('giantrades.automation-config.v1');
    expect(ready.readiness).toEqual({
      hasStrategy: true, hasApprovedRule: true, hasCapital: true, hasAccount: true,
      readyForPaper: true, readyForBrokerConnection: true,
    });
    expect(ready.ruleVersion?.ruleVersion).toBe('v1');
    expect(ready.ruleVersion?.spec.entry.conditions.length).toBe(2);
    expect(JSON.stringify(ready)).not.toMatch(/"(token|secret|password)"/i);

    const draft = createRobotExecutionConfig({
      robot: robot({ capital: 0 }),
      strategy: strategy(),
      ruleVersion: rule({ status: 'draft' }),
    });
    expect(draft.readiness.hasApprovedRule).toBe(false);
    expect(draft.readiness.readyForPaper).toBe(false);
    expect(draft.account).toBeNull();
  });

  it('does not leak data from another strategy', () => {
    const packet = createStrategyAgentPacket({
      strategy: strategy(),
      ruleVersions: [rule({ id: 'r-other', strategyId: 'st-2' })],
      examples: [example({ id: 'ex-other', strategyId: 'st-2' })],
      trades: [trade({ id: 't-other', strategyId: 'st-2' })],
      robots: [robot({ id: 'rb-other', strategyId: 'st-2' })],
    });
    expect(packet.ruleVersions).toHaveLength(0);
    expect(packet.researchExamples).toHaveLength(0);
    expect(packet.trades).toHaveLength(0);
    expect(packet.robots).toHaveLength(0);
  });
});
