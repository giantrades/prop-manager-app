// Contract handed to a Python automation runner. It contains only config/rules,
// never broker credentials; execution always requires a human-approved RuleVersion.

import type { Account, StrategyRuleVersion, TradingRobot, TradingStrategy } from './types';

export interface RobotExecutionConfigInput {
  robot: TradingRobot;
  strategy?: TradingStrategy | null;
  ruleVersion?: StrategyRuleVersion | null;
  account?: Account | null;
  generatedAt?: string;
}

export function createRobotExecutionConfig(input: RobotExecutionConfigInput) {
  const { robot, strategy, ruleVersion, account } = input;
  const hasStrategy = Boolean(strategy && strategy.id === robot.strategyId);
  const hasApprovedRule = Boolean(
    hasStrategy
    && ruleVersion
    && ruleVersion.strategyId === strategy.id
    && ruleVersion.status === 'validated',
  );
  const hasCapital = Number(robot.capital) > 0;
  const hasAccount = Boolean(robot.accountId);

  return {
    schemaVersion: 'giantrades.automation-config.v1',
    generatedAt: input.generatedAt || new Date().toISOString(),
    readiness: {
      hasStrategy,
      hasApprovedRule,
      hasCapital,
      hasAccount,
      readyForPaper: hasStrategy && hasApprovedRule && hasCapital,
      readyForBrokerConnection: hasStrategy && hasApprovedRule && hasCapital && hasAccount,
    },
    robot: {
      id: robot.id,
      name: robot.name,
      status: robot.status,
      strategyId: robot.strategyId || null,
      accountId: robot.accountId || null,
      capital: robot.capital,
      symbol: robot.symbol || null,
      timeframe: robot.timeframe || null,
      maxRiskPerTradePct: robot.maxRiskPerTradePct ?? null,
      maxDailyLossPct: robot.maxDailyLossPct ?? null,
      notes: robot.notes || '',
    },
    strategy: strategy
      ? {
        id: strategy.id,
        name: strategy.name,
        status: strategy.status,
        timeframe: strategy.timeframe || '',
        symbols: strategy.symbols || [],
      }
      : null,
    account: account
      ? {
        id: account.id,
        name: account.name,
        kind: account.kind,
        currency: account.currency,
        institution: account.institution || null,
      }
      : null,
    ruleVersion: ruleVersion
      ? {
        id: ruleVersion.id,
        strategyId: ruleVersion.strategyId,
        ruleVersion: ruleVersion.ruleVersion,
        label: ruleVersion.label || '',
        status: ruleVersion.status,
        approvedAt: ruleVersion.approvedAt || null,
        spec: ruleVersion.spec,
      }
      : null,
    executionGuidance: {
      orderExecution: 'This config does not send orders. A separate Python runner must perform risk checks and use an authorized broker/bridge adapter.',
      approvalRule: 'Only a ruleVersion with status "validated" is allowed to run in paper or live. Exporting this file does not bypass approval.',
      credentials: 'Never put broker/Supabase secrets in this file. Load them from environment variables or a secret store on the Python host.',
      eventsContract: 'Persist signal/order/fill/reject events with robotId, strategyId, ruleVersion, accountId, symbol, timestamps, prices, quantity, costs, slippage and the point-in-time feature snapshot. Feed them back to the control plane.',
      paperFirst: 'Run paper/shadow first, compare signals/fills with the backtest, then promote to demo/live only with explicit approval.',
      noLookahead: true,
    },
  };
}

export type RobotExecutionConfig = ReturnType<typeof createRobotExecutionConfig>;
