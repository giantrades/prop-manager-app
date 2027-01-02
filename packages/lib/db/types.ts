// STAGE 2 — Domain types (app-db v3). CamelCase por contrato.
// Fonte de verdade do schema: DOCS/02_STAGE1_DOMAIN/00-DOMAIN_MODEL.md
// Proibido snake_case aqui (só na borda Supabase, marcado // SUPABASE BOUNDARY).

export const DB_NAME = 'app-db';
export const DB_VERSION = 9;

/** Nomes finais das stores do IndexedDB (contrato 01-DATA_CONTRACT.md). */
export type StoreName =
  | 'accounts'
  | 'prop_extensions'
  | 'transactions'
  | 'positions'
  | 'trades'
  | 'payouts'
  | 'goals'
  | 'tax_records'
  | 'snapshots_networth'
  | 'firm_costs'
  | 'cards'
  | 'option_legs'
  | 'option_templates'
  | 'option_chain'
  | 'researchExamples'
  | 'strategies'
  | 'robots'
  | 'strategyRules'
  | 'backtestRuns'
  | 'meta';

export const STORE_NAMES: StoreName[] = [
  'accounts',
  'prop_extensions',
  'transactions',
  'positions',
  'trades',
  'payouts',
  'goals',
  'tax_records',
  'snapshots_networth',
  'firm_costs',
  'cards',
  'option_legs',
  'option_templates',
  'option_chain',
  'researchExamples',
  'strategies',
  'robots',
  'strategyRules',
  'backtestRuns',
  'meta',
];

/** Metadados obrigatórios de TODO registro (contrato 01-DATA_CONTRACT.md). */
export interface SyncedRecord {
  id: string;
  updatedAt: string; // ISO 8601 com timezone, nunca `split('T')`
  deviceId: string;
  version: number;
}

export type AccountKind =
  | 'bank'
  | 'wallet'
  | 'investment'
  | 'crypto'
  | 'cash'
  | 'prop';

export interface Account extends SyncedRecord {
  kind: AccountKind;
  name: string;
  currency: string;
  institution?: string;
  hidden: boolean;
  // Conta DESABILITADA (soft-disable): some das listas/pickers/conexões mas o registro
  // permanece — referências antigas (payouts/trades/widgets) mostram o nome em "ghost".
  disabled?: boolean;
  disabledAt?: string;
  defaultWeight: number;
  copyGroup?: string;
  copyMultiplier?: number;
  lotStep?: number;
  platformAccountId?: string;
  platformName?: string;
  lastPlatformSync?: string;
  // Saldo informado pela PLATAFORMA (bridge) — referência; o saldo do app é derivado do
  // ledger. Atualizado a cada leitura das conexões (aditivo, sincroniza).
  platformBalance?: number;
  platformBalanceAt?: string;
  // Firms — vínculo com uma empresa (cor propaga no app). Aditivo.
  firmId?: string;
}

// Status de vida de uma conta prop (campo `phase` do PropExtension). Estados:
// challenge, funded, live, demo, standby. Persistido em coluna TEXT (sem migration).
export type PropPhase =
  | 'challenge'
  | 'funded'
  | 'live'
  | 'demo'
  | 'standby';

// Legado: valores gravados antes desta simplificação (normalizados no read).
export type LegacyPropPhase = 'challenge1' | 'challenge2' | 'paused' | 'failed';

export interface PayoutRules {
  minProfit: number;
  minDaysSincePayout: number;
  feePct: number;
  method: string;
}

export type PayoutFrequency = 'daily' | 'weekly' | 'biweekly' | 'monthly';

export interface PropExtension {
  accountId: string; // FK 1:1 com Account.id
  nominalSize: number;
  challengeCost: number;
  phase: PropPhase;
  target: number;
  maxDD: number;
  trailingDD: number;
  dailyDD: number;
  consistencyPct: number;
  minDays: number;
  payoutRules: PayoutRules;
  profitSplit: number;
  payoutFrequency: PayoutFrequency;
  quantowerAccountId?: string;
  lastSync?: string;
  // Fuso horário da PRÓPRIA firm (não o do navegador) — ver FINANCIAL_FORMULAS.md
  timezoneOffsetMinutes?: number;
  updatedAt: string;
  deviceId: string;
  version: number;
}

export type TransactionKind =
  | 'payout_in'
  | 'challenge_cost'
  | 'reset_fee'
  | 'monthly_fee'
  | 'commission'
  | 'swap'
  | 'rebate'
  | 'expense'
  | 'income'
  | 'dividend'
  | 'option_premium'
  | 'transfer'
  | 'buy'
  | 'sell'
  | 'fee'
  | 'tax_reserve';

export interface TransactionRef {
  type: 'payoutId' | 'tradeId' | 'investmentId' | 'recurrence' | 'transfer';
  id: string;
}

export interface Transaction extends SyncedRecord {
  accountId: string;
  firmId?: string;
  kind: TransactionKind;
  amount: number;
  currency: string;
  rate?: number; // rate=0 PROIBIDO (zera cálculo silenciosamente)
  rateTimestamp?: string;
  date: string; // ISO 8601 com timezone
  ref?: TransactionRef;
  note?: string;
  category?: string; // G1 — id da categoria (ex.: 'moradia'). Aditivo; legado lê via prefixo na note.
  recurrence?: { freq: 'monthly'; day: number; everyMonths?: number }; // G6 — template recorrente (a cópia gerada NÃO carrega); I4 — everyMonths p/ trimestral/anual
  // A2 — anexos/comprovantes (base64 pequeno ou referência). Limite 300KB na UI.
  attachments?: Record<string, object>;
  // A4 — ativo da operação buy/sell (para FIFO de IR). Aditivo.
  asset?: { symbol: string; qty: number; price: number };
  // D1 — contas a pagar/receber. `undefined` = pago (legado); `false` = pendente.
  paid?: boolean;
  dueDate?: string; // ISO: vencimento da conta (a pagar/receber)
  // D2 — parcelamento: parcela atual / total + agrupador.
  installments?: { n: number; of: number; groupId: string };
  // D2 — cartão/fatura (agrupa lançamentos por cartão). `card` = nome (legado/texto);
  // `cardId` = vínculo com a entidade `Card` (quando escolhido da lista).
  card?: string;
  cardId?: string;
  // D4/H: estabelecimento dedicado (o ranking usa este campo; fallback = note). Aditivo.
  merchant?: string;
  // D4 — tags livres (ex.: 'viagem', 'trabalho').
  tags?: string[];
  // H5 — baixa da fatura do cartão (quitação/parcial). Marca a competência paga.
  // A transação é um `transfer` (neutro no caixa) — nunca vira despesa de novo.
  invoice?: { cardId: string; competencia: string };
  // H10 — id externo do extrato (FITID do OFX) para dedup forte na reimportação.
  externalId?: string;
}

export interface Position {
  id: string;
  accountId: string;
  symbol: string;
  qty: number;
  avgPrice: number; // na moeda da posição
  currency?: 'BRL' | 'USD'; // default BRL
  // A8 — renda fixa: accrual automático (só 'pre' com yieldRate; 'pos'/'ipca'
  // precisam de índice externo e caem no marco manual).
  assetKind?: 'equity' | 'fixed' | 'other'; // 'other' = imóvel/obra/bem (valor manual)
  yieldRate?: number; // a.a. decimal (ex.: 0.12). Juros compostos 365d (aproximação).
  yieldType?: 'pre' | 'pos' | 'ipca';
  // A2 — alertas de preço (dispara 1x até rearmar; ver priceService).
  alerts?: Array<{ id: string; dir: 'above' | 'below'; price: number }>;
  lastMarkPrice?: number; // na moeda da posição
  lastMarkAt?: string;
  updatedAt: string;
  deviceId: string;
  version: number;
}

export type TradeDirection = 'long' | 'short';
export type TradeSource = 'manual' | 'quantower' | 'ctrader' | 'csv';

export interface TradeAccountSplit {
  accountId: string;
  weight: number;
}

/** Execução de uma ordem dentro de um trade (fill). Campo ÚNICO — fim da
 * dualidade antiga `executions vs PartialExecutions` (PascalCase). */
export interface TradeExecution {
  side: 'entry' | 'exit' | 'buy' | 'sell';
  price: number;
  quantity: number;
  timestamp: string; // ISO 8601 com timezone
  commission?: number;
  fee?: number;
  swap?: number;
}

export interface Trade extends SyncedRecord {
  accountId?: string; // fallback pra trade de 1 conta só
  accounts?: TradeAccountSplit[];
  strategyId?: string;
  symbol: string;
  direction: TradeDirection;
  entryDatetime: string;
  exitDatetime?: string;
  qty: number;
  entryPrice: number;
  exitPrice?: number;
  commission: number;
  swap: number;
  rebate: number;
  fees: number;
  slippage?: number;
  // Opcionais usados pelas fórmulas (FINANCIAL_FORMULAS.md). Aditivos, não alteram
  // os campos obrigatórios já aprovados.
  stopPrice?: number; // risco inicial p/ R (null se não definido)
  takePrice?: number; // alvo (TP) capturado da posição (null se não definido)
  multiplier?: number; // contract size (default 1)
  strategyVersion?: string; // versão do playbook usada no trade (Strategy Versioning)
  // Execuções de fill (VWAP/MAE/MFE). Único campo — substitui `PartialExecutions`.
  executions?: TradeExecution[];
  // A2 — MAE/MFE reais (bridge futuro/manual). Quando presentes, `maeMfe()` os
  // prefere ao proxy via fills. M1 verdadeiro exigiria série intra-trade (fora do schema).
  mae?: number;
  mfe?: number;
  source: TradeSource;
  /** Optional execution robot link (robots are managed locally; no order is sent automatically). */
  robotId?: string;
  quantowerId?: string;
  // F5/F6 — plataforma de origem (qualquer broker). Dedup cTrader via primary-key `ct_<id>`.
  platformName?: string;
  platformTradeId?: string;
  platformAccountId?: string;
  resultNet: number;
  resultR: number | null;
  notes?: string;
  tags?: string[]; // J12 — etiquetas livres (minúsculas, sem espaços), p/ filtro e review
}

/**
 * Manual research example. Local-only by design: market context snapshots must not
 * enter the normal Supabase sync path until a dedicated research-data contract exists.
 */
export type ResearchOutcome =
  | 'unreviewed'
  | 'winner'
  | 'loser'
  | 'breakeven'
  | 'opportunity'
  | 'rejected';

export type ResearchDirection = 'long' | 'short' | 'unknown';

export type ResearchEntryOrderType = 'market' | 'limit' | 'stop' | 'stop_limit';

export interface ResearchBar {
  time: number; // Unix seconds, UTC
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  ticks: number;
}

export interface ResearchPlannedTarget {
  price: number;
  quantity: number;
}

/** Annotated order intent for research; it is never submitted to a broker. */
export interface ResearchOrderPlan {
  status: 'proposed';
  side: Exclude<ResearchDirection, 'unknown'>;
  entryOrderType: ResearchEntryOrderType;
  timeInForce: 'day' | 'gtc';
  quantityUnit: 'contracts' | 'shares' | 'lots' | 'units';
  entryPrice: number;
  quantity: number;
  stopLossPrice: number;
  stopLossQuantity: number;
  targets: ResearchPlannedTarget[];
}

export interface ResearchDrawingPoint {
  time: number;
  price: number;
}

export interface ResearchFibDrawing {
  id: string;
  type: 'fib';
  label?: string;
  from: ResearchDrawingPoint;
  to: ResearchDrawingPoint;
  levels: number[];
}

export interface ResearchLevelDrawing {
  id: string;
  type: 'level';
  label: string;
  price: number;
}

export interface ResearchMarkerDrawing {
  id: string;
  type: 'marker';
  time: number;
  text: string;
}

export type ResearchDrawing = ResearchFibDrawing | ResearchLevelDrawing | ResearchMarkerDrawing;

export interface ResearchExample extends SyncedRecord {
  symbol: string;
  timeframe: string;
  outcome: ResearchOutcome;
  direction: ResearchDirection;
  decisionTime: string;
  selectedFrom: string;
  selectedTo: string;
  contextFrom: string;
  contextTo: string;
  /** Fully closed bars strictly before decisionTime; safe input for pre-trade analysis. */
  preDecisionContext: ResearchBar[];
  /** Selected evaluation period; contains post-decision data and must not be used as entry features. */
  selectedBars: ResearchBar[];
  /** Bars after selectedTo, kept separate to make lookahead visible to future analysis. */
  postDecisionContext: ResearchBar[];
  /** JPEG data URL captured from the chart with the proposed order levels visible. */
  chartImageDataUrl?: string;
  /** Manual chart annotations: Fibonacci retracements, horizontal levels and study markers. */
  drawings?: ResearchDrawing[];
  orderPlan?: ResearchOrderPlan;
  volumeType?: string;
  symbolType?: string;
  loadedBarCount: number;
  notes?: string;
  /** Optional human-curated summary of an external AI review, fed back into future exports. */
  aiReview?: string;
  aiReviewUpdatedAt?: string;
  /** Optional link to the TradingStrategy being studied. */
  strategyId?: string;
  tags?: string[];
  dataSource: 'quantower';
  createdAt: string;
}

export type StrategyStatus = 'research' | 'backtest' | 'paper' | 'live' | 'paused' | 'retired';

/** Numbers reported by an external AI review; kept separate from computed metrics. */
export interface StrategyAiMetrics {
  sampleSize?: number;
  winRatePct?: number;
  avgR?: number;
  profitFactor?: number;
  expectancy?: number;
  notes?: string;
  informedAt?: string;
}

export interface TradingStrategy extends SyncedRecord {
  name: string;
  description?: string;
  thesis?: string;
  rules?: string;
  timeframe?: string;
  symbols?: string[];
  status: StrategyStatus;
  tags?: string[];
  aiReview?: string;
  aiReviewUpdatedAt?: string;
  aiReportedMetrics?: StrategyAiMetrics;
  createdAt: string;
}

export type StrategyRuleStatus = 'draft' | 'testing' | 'validated' | 'rejected' | 'archived';

export interface StrategyRuleDataset {
  symbol?: string;
  timeframe?: string;
  marketType?: 'futures' | 'cfd' | 'forex' | 'crypto' | 'stock' | 'other';
  session?: string;
  timezone?: string;
}

export interface StrategyRuleSpec {
  dataset: StrategyRuleDataset;
  entry: {
    direction: 'long' | 'short' | 'both';
    conditions: string[];
    confirmation?: string[];
    timeframe?: string;
  };
  parameters: Record<string, number | string | boolean>;
  stop: {
    type: 'fixed' | 'structure' | 'atr' | 'percent' | 'fib' | 'other';
    value?: number;
    reference?: string;
    description?: string;
  };
  targets: Array<{
    type: 'rMultiple' | 'fibExtension' | 'fixed' | 'structure' | 'other';
    value?: number;
    reference?: string;
    quantityPct?: number;
    description?: string;
  }>;
  risk: {
    riskPerTradePct?: number;
    maxDailyLossPct?: number;
    maxOpenPositions?: number;
  };
  costs: {
    spreadTicks?: number;
    slippageTicks?: number;
    commission?: number;
  };
  invalidation?: string[];
  notes?: string;
}

/** Immutable draft/approval record for one strategy rule version (local-only). */
export interface StrategyRuleVersion extends SyncedRecord {
  strategyId: string;
  ruleVersion: string;
  label?: string;
  status: StrategyRuleStatus;
  source: 'manual' | 'ai_import';
  aiNotes?: string;
  spec: StrategyRuleSpec;
  createdAt: string;
  approvedAt?: string;
}

export interface BacktestReportTrade {
  signalAt?: string;
  entryAt?: string;
  exitAt?: string;
  direction: string;
  entryPrice: number;
  stopPrice: number;
  targets?: Array<{ price: number; fraction?: number; type?: string; filled?: boolean }>;
  exitPrice?: number;
  resultNet?: number;
  resultR?: number | null;
  exitReason?: string;
  barsHeld?: number;
  fills?: Array<Record<string, unknown>>;
}

export interface BacktestReport {
  schemaVersion: string;
  engineVersion?: string;
  generatedAt?: string;
  rule?: {
    ruleVersion?: string;
    label?: string;
    spec?: {
      dataset?: Record<string, unknown>;
      entry?: { direction?: string; conditions?: string[]; confirmation?: string[] };
      stop?: Record<string, unknown>;
      targets?: Array<Record<string, unknown>>;
      costs?: Record<string, unknown>;
    };
  };
  dataset?: { bars?: number; from?: string; to?: string };
  options?: Record<string, unknown>;
  metrics?: Record<string, unknown>;
  trades?: BacktestReportTrade[];
  diagnostics?: Record<string, unknown>;
}

export type BacktestReviewDecision = 'accepted' | 'rejected' | 'needs_adjustment' | 'unreviewed';

export interface BacktestTradeReview {
  decision: BacktestReviewDecision;
  notes?: string;
  reviewedAt?: string;
}

/** Locally stored imported backtest report + human validation of simulated trades. */
export interface BacktestRunReview extends SyncedRecord {
  strategyId?: string;
  ruleVersion: string;
  schemaVersion: string;
  engineVersion?: string;
  symbol?: string;
  timeframe?: string;
  sourceFile?: string;
  report: BacktestReport;
  reviews: Record<string, BacktestTradeReview>;
  importedAt: string;
}

export type RobotStatus = 'draft' | 'paper' | 'live' | 'paused' | 'stopped';

export interface TradingRobot extends SyncedRecord {
  name: string;
  strategyId?: string;
  accountId?: string;
  /** Reference allocation for return calculations; never written to account balance. */
  capital: number;
  status: RobotStatus;
  symbol?: string;
  timeframe?: string;
  maxRiskPerTradePct?: number;
  maxDailyLossPct?: number;
  notes?: string;
  createdAt: string;
}

export type PayoutStatus = 'Pending' | 'Approved' | 'Paid';

export interface PayoutSplit {
  gross: number;
  net: number;
  fee: number;
}

export interface Payout extends SyncedRecord {
  accountIds: string[];
  /** Firm do payout. Fallback quando não há conta (conta perdida/removida) — gráficos por firm. */
  firmId?: string;
  /** Conta onde o líquido cai (wallet/banco/cash/crypto/outra conta). Credita o ledger dela. */
  destinationAccountId?: string;
  gross: number;
  fee: number;
  net: number;
  splitByAccount: Record<string, PayoutSplit>;
  status: PayoutStatus;
  method: string;
  attachments: Record<string, object>;
  date?: string; // data do pagamento (ISO) — usada pelo importer
}

export type GoalKind =
  | 'emergency'
  | 'networth'
  | 'property'
  | 'payout_year'
  | 'portfolio';

export interface Goal extends SyncedRecord {
  kind: GoalKind;
  targetValue: number;
  currentDerived: number; // SEMPRE derivado, nunca digitado
  deadline?: string;
  windowType?: 'calendar_year' | 'rolling_12m';
  name?: string;
}

export interface TaxRecord extends SyncedRecord {
  firmId?: string;
  accountId?: string;
  kind: 'dar' | 'carnet_leao' | 'pj';
  baseAmount: number;
  taxAmount: number;
  rate: number;
  rateTimestamp?: string;
  date: string;
  status: 'pending' | 'paid';
  note?: string;
}

export interface SnapshotNetworth extends SyncedRecord {
  netWorth: number;
  totalAccounts: number;
  totalPositions: number;
  liabilities: number;
  snapshotAt: string;
}

export type FirmCostKind =
  | 'challenge'
  | 'reset'
  | 'monthly'
  | 'commission_share';

/** Visão materializada de Transaction por firm — cache derivado, NÃO fonte de verdade. */
export interface FirmCost {
  id: string;
  firmId: string;
  accountId?: string;
  kind: FirmCostKind;
  amount: number;
  date: string;
  updatedAt: string;
  deviceId: string;
  version: number;
}

export interface Meta extends SyncedRecord {
  key: string;
  value: unknown;
}

/** Cartão de crédito como entidade (limite/fechamento/vencimento). */
export interface Card extends SyncedRecord {
  name: string;
  brand?: string;
  accountId?: string;
  currency: string;
  creditLimit: number;
  closingDay?: number;
  dueDay?: number;
}

// ---------------------------------------------------------------------------
// Opções (Options Analytics) — ver DOCS/10_MODULES/options/00-spec.md
// Fórmulas em DOCS/02_STAGE1_DOMAIN/02-FINANCIAL_FORMULAS.md § Opções.
// ---------------------------------------------------------------------------

export type OptionRight = 'call' | 'put';

export interface Greeks {
  delta: number;
  gamma: number;
  theta: number;
  vega: number;
  rho: number;
}

export type OptionSource = 'manual' | 'quantower';

/**
 * Perna de opção. `qty` com SINAL (+ long / − short), `entryPrice` em preço por ação
 * (prêmio), `multiplier` DO CONTRATO (US equity = 100) — nunca presumir 100.
 * Estratégias/posições são DERIVADAS (agrupadas por `groupId`), nunca duplicadas.
 */
export interface OptionLeg extends SyncedRecord {
  accountId: string;
  underlying: string;
  symbol: string;
  right: OptionRight;
  strike: number;
  expiry: string; // ISO date (vencimento) no fuso do mercado
  /** Momento exato do vencimento (ISO com hora/offset), quando conhecido — essencial p/ 0DTE. */
  expiryTime?: string;
  qty: number;
  multiplier: number;
  entryPrice: number;
  entryDatetime: string;
  exitPrice?: number;
  exitDatetime?: string;
  fees: number;
  ivEntry?: number;
  ivExit?: number;
  greeksEntry?: Greeks;
  groupId?: string;
  strategyId?: string;
  source: OptionSource;
  quantowerId?: string;
  tags?: string[];
}

export type OptionTemplateCategory = 'up' | 'down' | 'vol' | 'arb';

/** Perna de template: `strikeOffset` = 'atm' (no dinheiro) ou nº de passos do grid. */
export interface OptionTemplateLeg {
  right: OptionRight;
  qty: number;
  strikeOffset: 'atm' | number;
}

export interface OptionStrategyTemplate {
  id: string;
  name: string;
  category: OptionTemplateCategory;
  legs: OptionTemplateLeg[];
  description: string;
}

/** Template custom persistido (built-ins vivem no código — `options.ts`). */
export interface StoredOptionTemplate extends OptionStrategyTemplate, SyncedRecord {}

export type OptionQuoteSource = 'bridge' | 'computed' | 'manual';

/** Linha da cadeia — CACHE volátil (nunca fonte de verdade de posição). Ainda assim
 *  é persistida via DataService, então carrega os metadados de sync obrigatórios. */
export interface OptionChainQuote extends SyncedRecord {
  id: string; // `${underlying}:${expiry}:${strike}:${right}`
  underlying: string;
  expiry: string;
  /** Momento exato do vencimento (ISO com hora/offset), quando conhecido — essencial p/ 0DTE. */
  expiryTime?: string | null;
  strike: number;
  right: OptionRight;
  symbol: string;
  bid: number | null;
  ask: number | null;
  last: number | null;
  iv?: number | null;
  oi?: number | null;
  volume?: number | null;
  greeks?: Greeks | null;
  multiplier: number;
  at: string;
  source: OptionQuoteSource;
  /** Campos calculados localmente (BSM) em vez de vindos da fonte — proveniência por campo. */
  derivedFields?: Array<'iv' | 'greeks'>;
}

/** Payload exato de `datastore:change` (contrato 01-DATA_CONTRACT.md). */
export interface DatastoreChangePayload {
  timestamp: number;
  source: 'local' | 'sync:pull' | 'sync:push' | 'restore' | 'quantower';
  entityType?:
    | 'account'
    | 'transaction'
    | 'trade'
    | 'payout'
    | 'goal'
    | 'position'
    | 'card'
    | 'prop_extension'
    | 'tax_record'
    | 'snapshot_networth'
    | 'firm_cost'
    | 'option_leg'
    | 'option_template'
    | 'research_example'
    | 'strategy'
    | 'robot'
    | 'strategy_rule'
    | 'backtest_run'
    | 'meta';
  entityIds?: string[];
}
