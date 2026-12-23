import type { ResearchBar, ResearchExample, TradingStrategy } from './types';

interface ChartBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
  ticks?: number;
}

export interface CapturedResearchWindow {
  decisionTime: string;
  selectedFrom: string;
  selectedTo: string;
  contextFrom: string;
  contextTo: string;
  preDecisionContext: ResearchBar[];
  selectedBars: ResearchBar[];
  postDecisionContext: ResearchBar[];
  loadedBarCount: number;
}

export function researchFileStem(example: Pick<ResearchExample, 'symbol' | 'timeframe' | 'decisionTime' | 'selectedFrom'>) {
  return String(`${example.symbol}-${example.timeframe}-${example.decisionTime || example.selectedFrom || 'research'}`)
    .trim()
    .replace(/[^a-z0-9_-]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'research';
}

export function createResearchAiPacket(
  example: ResearchExample,
  chartImageFile: string | null,
  generatedAt = new Date().toISOString(),
) {
  return {
    schemaVersion: 'giantrades.research-analysis.v1',
    generatedAt,
    aiGuidance: {
      purpose: 'Review a manually catalogued market example and its proposed order plan.',
      structuredEntryContextNoLookahead: true,
      usePreDecisionContextForEntryAssessment: true,
      preDecisionContextDefinition: 'Only fully closed bars strictly before decisionTime.',
      selectedBarsAndPostDecisionContextAreOutcomeOnly: true,
      chartImageMayContainPostDecisionData: true,
      chartImageUseForEntryAssessment: false,
      chartAnnotationsAreHumanVisualAnnotations: true,
      chartAnnotationsMayRevealPostDecisionIdeas: true,
      useChartAnnotationsForBlindEntryAssessment: false,
      orderPlanStatus: 'proposed; annotation only; not submitted to any broker',
      chartImage: 'A separate JPEG file accompanies this JSON. It shows the full review chart and proposed levels; it may reveal post-decision bars and is for visual review only, not a blind entry assessment.',
    },
    strategyId: example.strategyId || null,
    instrument: {
      symbol: example.symbol,
      timeframe: example.timeframe,
      source: example.dataSource,
      volumeType: example.volumeType || 'unknown',
      symbolType: example.symbolType || 'unknown',
      loadedBarCount: example.loadedBarCount,
      loadedContextFrom: example.contextFrom,
      loadedContextTo: example.contextTo,
    },
    decision: {
      at: example.decisionTime || example.selectedFrom,
      direction: example.direction,
      fullyClosedBarsBeforeDecision: example.preDecisionContext || [],
    },
    reviewWindow: {
      from: example.selectedFrom,
      to: example.selectedTo,
      selectedOutcome: example.outcome,
      selectedBars: example.selectedBars || [],
      postDecisionContext: example.postDecisionContext || [],
    },
    chartAnnotations: example.drawings || [],
    proposedOrderPlan: example.orderPlan || null,
    thesisAndNotes: example.notes || '',
    aiReview: example.aiReview || '',
    aiReviewUpdatedAt: example.aiReviewUpdatedAt || null,
    chartImageFile,
  };
}

export function createResearchCatalogPacket(
  examples: ResearchExample[],
  generatedAt = new Date().toISOString(),
  strategies: TradingStrategy[] = [],
) {
  const rows = Array.isArray(examples) ? examples : [];
  const strategyRows = Array.isArray(strategies) ? strategies : [];
  return {
    schemaVersion: 'giantrades.research-catalog.v1',
    generatedAt,
    aiGuidance: {
      purpose: 'Compare all locally catalogued examples and propose falsifiable rules or questions for human review.',
      structuredEntryContextNoLookahead: true,
      usePreDecisionContextForEntryAssessment: true,
      preDecisionContextDefinition: 'Only fully closed bars strictly before decisionTime.',
      selectedBarsAndPostDecisionContextAreOutcomeOnly: true,
      chartImageMayContainPostDecisionData: true,
      chartImageUseForEntryAssessment: false,
      aiReviewIsPriorCommentary: true,
      doNotClaimValidatedEdgeFromThisCatalogAlone: true,
      requestedOutput: [
        'Separate observed patterns from hypotheses; report sample sizes and missing data.',
        'Flag lookahead, selection bias, and missing losers/breakevens/opportunities.',
        'Propose deterministic rules and out-of-sample tests; never imply orders are executed.',
        'Return suggestions that the human can paste back into each example aiReview field.',
        'For each strategy, return win rate, avg R, profit factor, expectancy, sample size and assumptions; label unverified estimates clearly.',
      ],
    },
    strategies: strategyRows.map((strategy) => ({
      id: strategy.id,
      name: strategy.name,
      description: strategy.description || '',
      thesis: strategy.thesis || '',
      rules: strategy.rules || '',
      status: strategy.status,
      timeframe: strategy.timeframe || '',
      symbols: strategy.symbols || [],
      tags: strategy.tags || [],
      aiReview: strategy.aiReview || '',
      aiReportedMetrics: strategy.aiReportedMetrics || null,
    })),
    exampleCount: rows.length,
    examples: rows.map((example) => createResearchAiPacket(
      example,
      example.chartImageDataUrl ? `${researchFileStem(example)}.jpg` : null,
      generatedAt,
    )),
  };
}

/**
 * Capture a clicked chart interval plus surrounding bars.
 * The snapshot is an OHLCV context window, not a substitute for provider tick history.
 */
export function captureResearchWindow(
  bars: ChartBar[],
  firstTime: number,
  secondTime: number,
  padding = 60,
): CapturedResearchWindow | null {
  if (!Array.isArray(bars) || bars.length === 0) return null;
  const firstIndex = bars.findIndex((bar) => bar.time === firstTime);
  const secondIndex = bars.findIndex((bar) => bar.time === secondTime);
  if (firstIndex < 0 || secondIndex < 0) return null;

  const selectedStartIndex = Math.min(firstIndex, secondIndex);
  const selectedEndIndex = Math.max(firstIndex, secondIndex);
  const start = bars[selectedStartIndex];
  const end = bars[selectedEndIndex];
  const contextStartIndex = Math.max(0, selectedStartIndex - Math.max(0, padding));
  const contextEndIndex = Math.min(bars.length, selectedEndIndex + Math.max(0, padding) + 1);
  const toResearchBars = (items: ChartBar[]): ResearchBar[] => items.map((bar) => ({
    time: Number(bar.time),
    open: Number(bar.open),
    high: Number(bar.high),
    low: Number(bar.low),
    close: Number(bar.close),
    volume: Number(bar.volume) || 0,
    ticks: Number(bar.ticks) || 0,
  }));
  const preDecisionContext = toResearchBars(bars.slice(contextStartIndex, selectedStartIndex));
  const selectedBars = toResearchBars(bars.slice(selectedStartIndex, selectedEndIndex + 1));
  const postDecisionContext = toResearchBars(bars.slice(selectedEndIndex + 1, contextEndIndex));
  const allContext = [...preDecisionContext, ...selectedBars, ...postDecisionContext];
  const iso = (seconds: number) => new Date(seconds * 1000).toISOString();

  return {
    decisionTime: iso(start.time),
    selectedFrom: iso(start.time),
    selectedTo: iso(end.time),
    contextFrom: iso(allContext[0].time),
    contextTo: iso(allContext[allContext.length - 1].time),
    preDecisionContext,
    selectedBars,
    postDecisionContext,
    loadedBarCount: bars.length,
  };
}
