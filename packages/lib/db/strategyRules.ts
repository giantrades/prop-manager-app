// Versioned machine-readable strategy rule contract.
// AI drafts enter as JSON; a human approves a version before any backtest/automation uses it.

import type { StrategyRuleSpec, StrategyRuleVersion, TradingStrategy } from './types';

export const STRATEGY_RULE_SCHEMA_VERSION = 'giantrades.strategy-rule.v1';

const DIRECTIONS = ['long', 'short', 'both'] as const;
const MARKET_TYPES = ['futures', 'cfd', 'forex', 'crypto', 'stock', 'other'] as const;
const STOP_TYPES = ['fixed', 'structure', 'atr', 'percent', 'fib', 'other'] as const;
const TARGET_TYPES = ['rMultiple', 'fibExtension', 'fixed', 'structure', 'other'] as const;

export interface RuleValidationResult {
  ok: boolean;
  spec: StrategyRuleSpec | null;
  errors: string[];
  warnings: string[];
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function optionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

function optionalNumber(value: unknown): number | undefined {
  if (value === '' || value == null) return undefined;
  const parsed = typeof value === 'number' ? value : Number(String(value).replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : undefined;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => (typeof item === 'string' ? item.trim() : '')).filter(Boolean);
}

export function validateStrategyRuleSpec(input: unknown): RuleValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const root = asObject(input);
  if (!root) return { ok: false, spec: null, errors: ['A regra precisa ser um objeto JSON.'], warnings };

  const datasetRaw = asObject(root.dataset) || {};
  const dataset: StrategyRuleSpec['dataset'] = {};
  if (datasetRaw.marketType != null) {
    if (MARKET_TYPES.includes(datasetRaw.marketType as never)) dataset.marketType = datasetRaw.marketType as never;
    else warnings.push(`dataset.marketType desconhecido: ${String(datasetRaw.marketType)}`);
  }
  dataset.symbol = optionalString(datasetRaw.symbol);
  dataset.timeframe = optionalString(datasetRaw.timeframe);
  dataset.session = optionalString(datasetRaw.session);
  dataset.timezone = optionalString(datasetRaw.timezone);

  const entryRaw = asObject(root.entry);
  if (!entryRaw) errors.push('entry é obrigatório.');
  const direction = entryRaw?.direction == null ? 'long' : entryRaw.direction;
  if (!DIRECTIONS.includes(direction as never)) errors.push('entry.direction deve ser long, short ou both.');
  const conditions = stringList(entryRaw?.conditions);
  if (!conditions.length) errors.push('entry.conditions precisa ter ao menos uma condição objetiva.');
  const confirmation = stringList(entryRaw?.confirmation);
  const entry: StrategyRuleSpec['entry'] = {
    direction: (DIRECTIONS.includes(direction as never) ? direction : 'long') as StrategyRuleSpec['entry']['direction'],
    conditions,
    ...(confirmation.length ? { confirmation } : {}),
    ...(optionalString(entryRaw?.timeframe) ? { timeframe: optionalString(entryRaw?.timeframe) } : {}),
  };

  const parameters: StrategyRuleSpec['parameters'] = {};
  if (root.parameters != null) {
    const rawParams = asObject(root.parameters);
    if (!rawParams) {
      errors.push('parameters deve ser um objeto com valores number/string/boolean.');
    } else {
      for (const [key, value] of Object.entries(rawParams)) {
        if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') {
          parameters[key] = value;
        } else {
          warnings.push(`Parâmetro ignorado (valor não primitivo): ${key}`);
        }
      }
    }
  }

  const stopRaw = asObject(root.stop);
  if (!stopRaw) errors.push('stop é obrigatório.');
  const stopType = stopRaw?.type;
  if (!STOP_TYPES.includes(stopType as never)) errors.push('stop.type inválido.');
  const stop: StrategyRuleSpec['stop'] = {
    type: (STOP_TYPES.includes(stopType as never) ? stopType : 'other') as StrategyRuleSpec['stop']['type'],
    ...(optionalNumber(stopRaw?.value) != null ? { value: optionalNumber(stopRaw?.value) } : {}),
    ...(optionalString(stopRaw?.reference) ? { reference: optionalString(stopRaw?.reference) } : {}),
    ...(optionalString(stopRaw?.description) ? { description: optionalString(stopRaw?.description) } : {}),
  };

  const targetsRaw = root.targets;
  const targets: StrategyRuleSpec['targets'] = [];
  if (!Array.isArray(targetsRaw) || targetsRaw.length === 0) {
    errors.push('targets precisa ter ao menos um alvo.');
  } else {
    targetsRaw.forEach((item, index) => {
      const target = asObject(item);
      if (!target) {
        errors.push(`targets[${index}] precisa ser um objeto.`);
        return;
      }
      if (!TARGET_TYPES.includes(target.type as never)) errors.push(`targets[${index}].type inválido.`);
      const quantityPct = optionalNumber(target.quantityPct);
      if (quantityPct != null && (quantityPct <= 0 || quantityPct > 100)) {
        errors.push(`targets[${index}].quantityPct deve estar entre 0 e 100.`);
      }
      targets.push({
        type: (TARGET_TYPES.includes(target.type as never) ? target.type : 'other') as StrategyRuleSpec['targets'][number]['type'],
        ...(optionalNumber(target.value) != null ? { value: optionalNumber(target.value) } : {}),
        ...(optionalString(target.reference) ? { reference: optionalString(target.reference) } : {}),
        ...(quantityPct != null ? { quantityPct } : {}),
        ...(optionalString(target.description) ? { description: optionalString(target.description) } : {}),
      });
    });
  }

  const riskRaw = asObject(root.risk) || {};
  const costsRaw = asObject(root.costs) || {};
  const risk: StrategyRuleSpec['risk'] = {};
  const maxOpen = optionalNumber(riskRaw.maxOpenPositions);
  if (maxOpen != null) risk.maxOpenPositions = maxOpen;
  const riskPct = optionalNumber(riskRaw.riskPerTradePct);
  if (riskPct != null) risk.riskPerTradePct = riskPct;
  const dailyPct = optionalNumber(riskRaw.maxDailyLossPct);
  if (dailyPct != null) risk.maxDailyLossPct = dailyPct;
  const costs: StrategyRuleSpec['costs'] = {};
  const spread = optionalNumber(costsRaw.spreadTicks);
  if (spread != null) costs.spreadTicks = spread;
  const slippage = optionalNumber(costsRaw.slippageTicks);
  if (slippage != null) costs.slippageTicks = slippage;
  const commission = optionalNumber(costsRaw.commission);
  if (commission != null) costs.commission = commission;

  const invalidation = stringList(root.invalidation);
  const notes = optionalString(root.notes);
  if (!notes && !Object.keys(parameters).length) warnings.push('Considere documentar parameters e notes para o agente.');
  if (!stringList(entryRaw?.confirmation).length) warnings.push('Nenhuma confirmação extra definida.');

  const spec: StrategyRuleSpec = {
    dataset,
    entry,
    parameters,
    stop,
    targets,
    risk,
    costs,
    ...(invalidation.length ? { invalidation } : {}),
    ...(notes ? { notes } : {}),
  };
  return { ok: errors.length === 0, spec: errors.length ? null : spec, errors, warnings };
}

export interface ParsedRuleJson extends RuleValidationResult {
  version?: string;
  label?: string;
  aiNotes?: string;
}

export function parseStrategyRuleJson(text: string): ParsedRuleJson {
  let raw = String(text || '').trim();
  // Common LLM wrapper: ```json ... ``` (or text before/after the fenced block).
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  if (fenced) raw = fenced[1].trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (firstError) {
    // Last resort: extract the outermost JSON object from prose around it.
    const start = raw.indexOf('{');
    const end = raw.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        parsed = JSON.parse(raw.slice(start, end + 1));
      } catch {
        return { ok: false, spec: null, errors: [`JSON inválido: ${firstError instanceof Error ? firstError.message : String(firstError)}`], warnings: [] };
      }
    } else {
      return { ok: false, spec: null, errors: [`JSON inválido: ${firstError instanceof Error ? firstError.message : String(firstError)}`], warnings: [] };
    }
  }
  const wrapper = asObject(parsed);
  const candidate = asObject(wrapper?.spec) || asObject(wrapper?.rule) || wrapper;
  const validation = validateStrategyRuleSpec(candidate);
  return {
    ...validation,
    version: optionalString(wrapper?.version),
    label: optionalString(wrapper?.label),
    aiNotes: optionalString(wrapper?.aiNotes) || optionalString(wrapper?.notes),
  };
}

export function nextRuleVersion(
  rules: Array<Pick<StrategyRuleVersion, 'strategyId' | 'ruleVersion'>>,
  strategyId?: string,
): string {
  const relevant = strategyId ? rules.filter((rule) => rule.strategyId === strategyId) : rules;
  const max = relevant.reduce((highest, rule) => {
    const match = /^v(\d+)$/i.exec(String(rule.ruleVersion || '').trim());
    return match ? Math.max(highest, Number(match[1])) : highest;
  }, 0);
  return `v${max + 1}`;
}

export function pickCurrentRuleVersion(rules: StrategyRuleVersion[]): StrategyRuleVersion | null {
  if (!Array.isArray(rules) || rules.length === 0) return null;
  const sorted = [...rules].sort((a, b) => String(b.approvedAt || b.updatedAt || b.createdAt || '').localeCompare(String(a.approvedAt || a.updatedAt || a.createdAt || '')));
  return sorted.find((rule) => rule.status === 'validated') || sorted.find((rule) => rule.status === 'testing') || sorted[0];
}

export function createStrategyRuleTemplate(strategy?: Partial<TradingStrategy>) {
  return {
    schemaVersion: STRATEGY_RULE_SCHEMA_VERSION,
    version: 'v1',
    label: 'Rascunho inicial',
    dataset: {
      symbol: strategy?.symbols?.[0] || '',
      timeframe: strategy?.timeframe || '5m',
      marketType: String(strategy?.symbols?.[0] || '').includes(':') ? 'futures' : 'cfd',
      session: 'NY',
      timezone: 'UTC',
    },
    entry: {
      direction: 'long',
      conditions: ['close > sma(close, 20)', 'volume > sma(volume, 20)'],
      confirmation: ['atr(14) > 0'],
      timeframe: strategy?.timeframe || '5m',
    },
    parameters: {
      lookbackBars: 20,
      atrPeriod: 14,
    },
    stop: {
      type: 'atr',
      value: 1.5,
      reference: 'atr(14)',
      description: 'Stop a 1,5x ATR(14); expressão determinística point-in-time.',
    },
    targets: [
      { type: 'rMultiple', value: 1.5, quantityPct: 50 },
      { type: 'rMultiple', value: 2.5, quantityPct: 50 },
    ],
    risk: { riskPerTradePct: 0.5, maxDailyLossPct: 2, maxOpenPositions: 1 },
    costs: { spreadTicks: 0, slippageTicks: 0, commission: 0 },
    invalidation: ['Descrever o que invalida o sinal antes da entrada'],
    notes: 'Rascunho gerado/importado para revisão humana; não executar ordens com base apenas neste texto.',
  };
}
