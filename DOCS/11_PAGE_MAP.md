# MAPA DE PÁGINAS — onde vive cada tela, funcionalidade e UI

> **Para a IA:** este é o índice de navegação do código. Antes de mexer em qualquer
> tela, ache a rota aqui e siga a coluna "Container" → "UI" → "Motor". Para melhorias
> por página, use o agente `module-page-improvements` com o nome da rota.
>
> **Regra dura:** o container (em `main-app/src/pages`) só **liga** UI ↔ motor.
> Cálculo financeiro vive em `packages/lib/db`. A UI (`packages/ui`) **nunca** calcula —
> só renderiza props. Tema/glass em `packages/ui/styles.css`.

## 1. Arquitetura em uma tela

```
main-app/src/App.jsx ........ Rotas + Command palette + atalhos + PWA + ErrorBoundary
        │  providers (main.jsx)
        ▼
packages/state/FinanceContext.jsx .... useFinance() → { ds, chain, money, wealth, risk, cloud }
packages/state/CommandContext.jsx .... useCommandSnapshot() → snapshot/actions/insights (Home)
        │
        ▼
main-app/src/pages/**/*.jsx .......... CONTAINERS (carregam dados do motor, passam props)
        │
        ▼
packages/ui/*.tsx .................... COMPONENTES (render puro; recharts; aria)
        │
        ▼
packages/lib/db/*.ts ................. MOTORES (DataService, DataChainEngine, selectors)
```

- **Navegação:** `main-app/src/navConfig.js` (fonte única: âncoras da sidebar + abas + palette).
- **Abas de módulo:** `main-app/src/ModuleTabs.jsx` (`<ModuleTabs module="dinheiro" />`).
  A barra renders only the module children (sem divisores/labels de grupo).
- **Sidebar:** `main-app/src/Navbar.jsx` (clique no módulo → dashboard; sem acordeão).
- **Tema/glass:** `packages/ui/styles.css` (+ `main-app/src/styles.css` p/ shell).

## 2. Mapa rápido (rota → módulo → arquivos)

| Rota | Módulo (aba) | Container | UI | Motor / dados |
|---|---|---|---|---|
| `/` | Home | `command/HomePage.jsx` | `HomeCommandCenter.tsx` | `useCommandSnapshot` |
| `/calendar` | Home | `command/CalendarPage.jsx` | `FinancialCalendar.tsx` | `ds.trades/txs`, `economicCalendar.ts`, `optionExpiryEvents` (camada Opções) |
| `/actions` | Home | `command/ActionCenterPage.jsx` | `ActionCenter.tsx` | `useCommandSnapshot().actions` |
| `/trading` | Trading | `command/TradingDashboardPage.jsx` | `JournalDashboard.tsx` | `risk.snapshot()`, `ds.trades`, checklist |
| `/journal` | Trading | `trading/JournalPage.jsx` | `HeatmapSection`, `BreakdownSection`, `HistogramR`, `DurationAnalysis`, `WeeklyReview`, `PlaybookPanel`, `NotesEditor` | `ds.trades`, `journalAnalytics.ts` |
| `/trades` | Trading | `trading/TradesPage.jsx` | `Trades.tsx`, `TradeForm.tsx` | `ds.trades`, `chain.syncTrade/deleteTrade`, `csvImport.ts` |
| `/research` | Research | `research/ResearchDashboardPage.jsx` | Hub de atalhos (estratégias, lab, backtests, automação, opções) | `DataService.strategies/robots/researchExamples/optionLegs` |
| `/research/options` (redirect `/options`) | Research | `trading/OptionsPage.jsx` | `options/OptionAnalyzer.tsx`, `OptionDesk.tsx`, `OptionChainEditor.tsx`, `OptionSmile.tsx`, `OptionPositions.tsx`, `OptionLegForm.tsx`, `OptionBoundary.tsx` | `options.ts` (templates/agregação/rolagem/fechamento), `optionsImport.ts` (CSV), `financialFormulas.ts § Opções` (BSM/gregas/payoff/T+0/What-If/risco), `ds.optionChain/optionLegs/meta` |
| `/playbook` | Trading | `trading/PlaybookPage.jsx` | `PreTradeChecklist`, `Strategies`, `EmotionalDiary` | `strategies.ts`, `checklist.ts` |
| `/research/lab` (redirect `/strategy-research`) | Research | `trading/StrategyResearchPage.jsx` | `lightweight-charts` candles + volume, seleção, desenhos, estratégia e catálogo | `QuantowerAdapter`, `DataService.researchExamples/strategies`, `researchExamples.ts` |
| `/research/strategies` (redirect `/strategies`) | Research | `trading/StrategiesPage.jsx` | Cards de estratégias, métricas, dados IA e dossiê | `DataService.strategies/robots/researchExamples/trades`, `strategyManagement.ts`, `strategies.ts` |
| `/research/backtests` (redirect `/backtest-review`) | Research | `trading/BacktestReviewPage.jsx` | Importa relatório de backtest, gráfico com níveis/RR/motivo e validação humana por operação | `DataService.backtestRuns`, `backtestReviews.ts`, `QuantowerAdapter`, `lightweight-charts` |
| `/research/automation` (redirect `/automation`, `/robots`) | Research | `trading/RobotsPage.jsx` | Automação/robôs Python: capital, estratégia/conta, status e desempenho derivado | `DataService.robots/strategies/accounts/trades`, `strategyManagement.ts` |
| `/risk` | Trading | `command/EngineViews.jsx` → `RiskPage()` | `RiskCenter.tsx` | `risk.snapshot()` |
| `/live-positions` | Trading | `trading/LivePositionsPage.jsx` | (tabela inline) | `usePlatform().livePositions`, `QuantowerAdapter.modifyPosition/closePosition` |
| `/contas` | Contas | `command/AccountsDashboardPage.jsx` | `RiskCenter` pills (inline) | `risk.snapshot()`, `firmPnlByFirm`, `listFirms` |
| `/accounts` | Contas | `trading/AccountsPage.jsx` | `Accounts.tsx` (reg. de contas), `AccountDetail.tsx` (modal) | `ds.accounts`, `computeAccountBalance`, `propExtensions`, `listFirms` |
| `/firms` | Contas | `trading/FirmsPage.jsx` | `FirmPnl.tsx` | `listFirms`/`saveFirm`/`deleteFirm`, `firmPnlByFirm`, `firmPnlHistory` |
| `/gastos` | Gastos | `command/GastosDashboardPage.jsx` | — | `computeFreeCash`, `budgetStatus`, `expensesByCategory`, `pendingBills`, `upcomingBills`, `invoiceStatus` |
| `/expenses` | Gastos | `command/EngineViews.jsx` → `ExpensesPage()` | `Expenses.tsx`, `QuickAddExpense.tsx` | `money.ts` (recorrentes/cartão), `bankImport.ts` |
| `/gastos/orcamento` | Gastos | `command/BudgetPage.jsx` | — | `budgetStatus`, `rolloverAmount`, `suggestBudget` |
| `/gastos/categorias` | Gastos | `command/CategoriasPage.jsx` | — | `listCategories`, `saveCategory`, `mergeCategories`, `removeCategory`, `categoryUsage` |
| `/investimentos` | Investimentos | `command/InvestmentsDashboardPage.jsx` | `NetWorth.tsx` | `wealth.netWorth()`, `portfolio()`, `netWorthSeries()` |
| `/portfolio` | Investimentos | `command/EngineViews.jsx` → `PortfolioPage()` | `Portfolio.tsx` | `wealth.portfolio()`, `priceService.ts` |
| `/networth` | Investimentos | `command/EngineViews.jsx` → `NetWorthPage()` | `NetWorth.tsx` | `wealth.netWorth()`, `netWorthSeries()` |
| `/payouts` | Investimentos | `trading/PayoutsPage.jsx` | `Payouts.tsx`, `PayoutCenter.tsx` (alocar inline) | `ds.payouts`, `chain.applyPayout`, `money.applyPayoutAllocation` |
| `/planejamento` | Planejamento | `command/PlanningDashboardPage.jsx` | `Goals.tsx`, `Forecast.tsx` | `wealth.goals()`, `forecast()`, `safeAvailable()` |
| `/goals` | Planejamento | `trading/WealthEditors.jsx` → `GoalsManagePage()` | `GoalsEditor.tsx`, `Goals.tsx` | `ds.goals`, `wealth.goals()` |
| `/forecast` | Planejamento | `command/EngineViews.jsx` → `ForecastPage()` | `Forecast.tsx` | `wealth.forecast()`, `safeAvailable()` |
| `/journal-events` | Planejamento | `command/EngineViews.jsx` → `FinancialJournalPage()` | `FinancialJournal.tsx` | `wealth.suggestJournalEvents()`, `listJournalEvents()` |
| `/reports` | Relatórios | `command/ReportsPage.jsx` | (recharts inline) | `firmPnlHistory`, `freeCash`, `taxCockpit`, `netWorth` |
| `/market` | Market | `market/MarketDashboardPage.jsx` | `market/MarketOverview.tsx` | `useMarketData`, `buildOverview`/`buildRiskComposite`/`buildBreadth` (`marketData.ts`) |
| `/market/heatmap` | Market | `market/MarketHeatmapPage.jsx` | `market/MarketHeatmap.tsx`, `MarketEtfMap.tsx`, `MarketBasketHeatmap.tsx` (+ `treemap.ts`) | `useMarketData`, `buildHeatmap`/`buildEtfMap`/`buildThemes`/`buildFactors` |
| `/market/breadth` | Market | `market/MarketBreadthPage.jsx` | `market/MarketBreadthHub.tsx` | `useMarketData`, `buildBreadthDetail`/`buildThemes`/`buildFactors` |
| `/market/movers` | Market | `market/MarketMoversPage.jsx` | `market/MarketMovers.tsx` | `useMarketData`, `buildMovers` |
| `/macro` | Market | `macro/MacroDashboardPage.jsx` | `market/MacroDashboard.tsx` | `useMarketData`, `buildMacroDashboard`/`Summary`/`Pulse`/`Movers` (`macroDashboard.ts`), `buildAlerts`/`buildIntradayBreadth` |
| `/macro/news` (redirect `/macro/events`) | Market | `macro/MacroNewsPage.jsx` | `market/MacroNews.tsx` | `useNews`, `rankNews` (`news.ts`) |
| `/macro/rates` (redirect `/macro/vol`, `/macro/curves`) | Market | `macro/MacroRatesVolPage.jsx` | `market/MacroRatesVol.tsx` (juros + crédito + curva + vol numa página) | `useMarketData`, `buildRatesLiquidity`/`buildCreditStress`, `buildYieldCurve`/`buildYieldSpreads`, `buildVolRegime` |
| `/scanner` | Scanner | `scanner/ScannerScreenerPage.jsx` | `market/MarketScreener.tsx` | `useMarketData` (chave `market`), `buildScreener` (`marketScanner.ts`) |
| `/settings` | Sistema | `trading/SettingsPage.jsx` | Status do sync (100% automático, sem botões) | `supabase`, `useCloudStatus`, `useCurrency` |
| `/settings/notificacoes` | Sistema | `trading/NotificationsSettingsPage.jsx` | Regras de ações/alertas + push | `getActionRules`, `useCommandSnapshot`, `usePush` |
| `/quantower` | Sistema | `trading/QuantowerPage.jsx` | `ConnectionsManager.jsx` | `quantowerAdapter`, `quantowerIngest.ts` |
| `/import` | Sistema | `trading/DataPage.jsx` | — | `bankImport.ts`, `importPayouts.ts` |

> Rotas legadas removidas das abas: `/live*` redirecionam para `/macro`; `/macro/session-tape`
> e `/macro/crypto` para `/macro`; `/crypto` para `/macro`. Páginas antigas continuam no repo
> sem entrada de navegação.

## 3. Detalhe por módulo

### Home (âncora `home`) — dashboard `/`
- **HomePage** `command/HomePage.jsx` — snapshot + widgets (`WIDGETS` localStorage
  `homeWidgetsHidden`) + painel Personalizar. UI: `HomeCommandCenter.tsx`
  (hero patrimônio + widgets Trading/Gastos/Investimentos/Opções/Contas/Metas + widget
  **Estratégias & Robôs** `StrategyRobotSummary.jsx` no mesmo padrão `hc-widget`, abaixo de
  Contas/Metas + Ações + Calendário + Insights).
- **CalendarPage** `command/CalendarPage.jsx` — calendário unificado (trades, bills, tax,
  aportes). UI `FinancialCalendar.tsx`.
- **ActionCenterPage** `command/ActionCenterPage.jsx` — flags dos motores. UI `ActionCenter.tsx`.

### Trading (âncora `trading`) — dashboard `/trading`
- **TradingDashboardPage** — PnL hoje, contas em risco, checklist do dia + `JournalDashboard`.
  Abas **Resumo | Journal | Trades | Positions & Orders** (enxuto: pesquisa/automação/opções
  foram para o módulo Research).
- **JournalPage** — 2 modos internos: Review | Playbook. Review = heatmaps (sessão/dia da
  semana/mapa mundial), breakdowns, distribuição R, duração e review semanal; notas por
  `NotesEditor.tsx`. Analytics em `journalAnalytics.ts` (testes `journalAnalytics.test.ts`).
  A lista/CRUD de trades saiu daqui para a aba **Trades**.
- **TradesPage** (`/trades`) — tabela de trades (busca/ordenação/paginação/cards no mobile),
  cadastro/edição via `TradeForm.tsx`, import/export CSV e exclusão em lote (com lápides
  anti-reimport). Escrita sempre por `ds.trades.put` + `chain.syncTrade`; exclusão por
  `chain.deleteTrade` + `rememberDeletedTrades`.
- **PlaybookPage** — checklist do dia + edge por estratégia + diário emocional×R.

### Research (âncora `research`) — dashboard `/research`
> Workspace próprio para pesquisa, validação e automação (saiu do Trading).
> Abas: **Resumo | Estratégias | Research Lab | Backtests | Automação | Opções**.
> Rotas antigas redirecionam para as novas (`/options`→`/research/options`,
> `/strategy-research`→`/research/lab`, `/backtest-review`→`/research/backtests`,
> `/strategies`→`/research/strategies`, `/automation` e `/robots`→`/research/automation`).
- **ResearchDashboardPage** (`/research`) — hub com atalhos e contagens (estratégias, robôs,
  exemplos, pernas de opções) para cada área.
- **Estratégias** (`/research/strategies`) — cards por estratégia, métricas derivadas dos trades,
  regras e dados de IA; aviso de metodologia recolhido.
- **Research Lab** (`/research/lab`) — coleta de exemplos com contexto de candles, tese e revisão;
  limites/guia recolhidos em `<details>`.
- **Backtests** (`/research/backtests`) — importa relatório, valida R:R e revisão humana;
  instruções recolhidas.
- **Automação** (`/research/automation`) — robôs Python, capital, status e PnL vinculado;
  limites de execução recolhidos.
- **Opções (F2/F3 offline — spec em `DOCS/10_MODULES/options/00-spec.md`)** — `/research/options`
  (no módulo Research; era uma aba do Trading): **Analyzer**
  (`packages/ui/options/OptionAnalyzer.tsx` — 37 templates, payoff, breakevens, gregas),
  **Desk** (`OptionDesk.tsx` — chain com IV/Δ/OI + paper), **Smile** (`OptionSmile.tsx`) e
  **Posições** (`OptionPositions.tsx`). Paper → "Salvar estratégia" grava em `option_legs`.
  Sub-abas atuais: Analyzer · **Cotações** (`OptionChainEditor.tsx`: manual + CSV) · Smile ·
  Posições (fechar/rolar/exercer, registrar operação `OptionLegForm.tsx`, risk gate).
  Parâmetros (spot por subjacente, taxa, multiplicador padrão, estresse) em `meta['options.settings']`.
  Widgets em outras páginas: Journal → `options/OptionAnalytics.tsx` (por subjacente);
  Investimentos → `options/OptionIncomeDetail.tsx` (cobertura/yield/data-com/assignments);
  Calendar → camada "Opções" com vencimentos + data-com. Dados via `options/useOptionData.ts`.
  Motor `packages/lib/db/options.ts` + fórmulas no contrato (seção Opções). Live é a F3
  (bridge `04_STAGE3_TRADING_OS/06-OPTIONS_BRIDGE_SPEC.md`). Widget **Renda de opções**
  (`OptionIncome.tsx`) no Trading Resumo.
- **RiskCenter** (`EngineViews.jsx → RiskPage`) — drawdown/headroom/live via `risk.ts`.
- **LivePositionsPage** (`/live-positions`) — posições **abertas/ao vivo** da plataforma
  (`usePlatform().livePositions`); edita SL/TP (`modifyPosition`) e fecha (`closePosition`).
  Fonte é o bridge (Quantower/cTrader) — sem storage próprio.
  SL/TP: usa o que o bridge manda em `/positions` (`sl`/`tp`); quando vem vazio (plataforma
  guarda SL/TP como ordens separadas), `mergeOrdersIntoPositions`
  (`packages/utils/livePositionSlTp.ts`) infere das **ordens pendentes** (casa por `positionId`
  e, em fallback, conta+símbolo+lado oposto; `stop`→SL, `limit`→TP). Valores inferidos
  aparecem como "sugeridos" (input tracejado) e só vão ao bridge quando o usuário salva.
  `getOrders` expõe `positionId` e `QuantowerAdapter.normalizeOrder` normaliza também o SSE.

### Contas (âncora `contas`) — dashboard `/contas`
- **AccountsDashboardPage** — contas prop ativas, equity total, risco (STOP/WARN/SAFE),
  firms/contas, lista de contas com pill + P&L por firm. Abas Resumo|Contas|Firms.
- **AccountsPage** — **registro unificado de contas** (prop, banco, carteira, investimento,
  cripto, dinheiro): resumo, busca, filtro por tipo, cards com saldo/nominal e cor da firm,
  modal criar/editar (regras da prop quando `kind=prop`, firm — com "+ Nova empresa" inline
  — e plataforma) e modal de painel (`AccountDetail`). UI em `Accounts.tsx`.
- **FirmsPage** — cadastro de empresas/corretoras (nome, tipo, cor, logo, obs) + P&L por firm
  (`FirmPnl`); a **cor da firm propaga** para contas, pills e gráficos. Persistido em `meta`
  via `firms.ts` (`listFirms`/`saveFirm`/`deleteFirm`).

### Gastos (âncora `gastos`) — dashboard `/gastos`
- **GastosDashboardPage** — porta de entrada: gasto do mês, orçamento, a pagar, saldo do mês,
  próximas a vencer (15d), projeção de caixa, top categorias, faturas e últimos lançamentos.
  Widgets reordenáveis/ocultáveis (layout no meta `ui:widgets:gastos`) e com tendência (Δ + sparkline).
- **ExpensesPage** (aba "Lançamentos", `/expenses`) — Gastos estilo Mobills: mês em destaque
  no topo com setas + picker de mês/ano (grade de 12 meses, navegação de ano e "mês atual"),
  seletor de conta padrão ao lado com dropdown próprio (busca quando há muitas contas,
  ordenado por nome; contas de propfirm/desabilitadas/ocultas ficam fora do Gastos) e menu
  **⋯** (novo lançamento completo/transferir/importar); só lançamentos pessoais
  (despesas/receitas pessoais + transferências; fees/swaps/comissões de trading ficam no
  ledger do Trading), resumo em cards neutros com acento por tipo, Quick Add (≤3 toques; usa
  a conta do topo), e a seção **Lançamentos** concentra busca automática + botão de filtro
  compacto (sem toggle ganhos/gastos/tudo nem botão Novo), extrato agrupado por dia com
  total diário (ganhos verdes/gastos vermelhos), **Contas em aberto** explicada (lançamentos
  marcados como não pagos/recebidos; Pagar/Receber quita e mostra toast), recorrentes em bloco
  recolhido e formulário em sheet (campos avançados em "Mais opções", recorrência disponível
  para gasto e ganho). Ações secundárias (transferir/importar extrato OFX/CSV/QIF/PDF/foto)
  ficam no menu ⋯. Sem export CSV. UI `Expenses.tsx` + `QuickAddExpense.tsx` (conta controlada
  pelo topo). Testes `expenses.test.ts`, `bankImport.test.ts`, `amount.test.ts`.
- **BudgetPage** (aba "Orçamento e Projeção", `/gastos/orcamento`) — resumo (orçamento/gasto/
  ainda posso gastar), **Recorrentes mensais** (cadastro/edição/exclusão de ganhos e gastos
  fixos com descrição, valor, categoria, conta pessoal, dia, frequência; totais fixos +
  sobra fixa; geração automática das parcelas até o mês atual e botão manual se pendente),
  metas por categoria com rollover, meta de poupança e projeção de caixa. As antigas seções
  "Copiar do mês anterior" e "Sugestões (média 3 meses)" foram removidas.
  Testes `expenses.test.ts` (recorrência de gasto e ganho, mês-âncora sem duplicar).
- **CategoriasPage** (aba "Categorias", `/gastos/categorias`) — CRUD (ícone/cor/pai/subcategoria),
  mesclar, remover com reatribuição, reordenar, preview de uso e pack de impostos.
- **ForecastPage** (`/forecast`) — projeção de caixa 30/60/90 (wealth).

### Investimentos (âncora `investimentos`) — dashboard `/investimentos`
- **InvestmentsDashboardPage** — patrimônio, investido, PnL, maiores posições + série
  (`NetWorth`). Abas Resumo|Portfolio|Net Worth|Payouts e Withdrawals.
- **PortfolioPage** — resumo/alloc/DCA/histórico/benchmark CDI + preço live
  (`priceService.ts`) + alertas + proventos. Aba **Configurar** (FX+CDI) no próprio módulo.
- **NetWorthPage** — patrimônio derivado + snapshots. UI `NetWorth.tsx`.
- **PayoutsPage** — "Payouts e Withdrawals": CRUD de payout (`chain.applyPayout`) + alocação
  inline (Tax→Living→Invest→Cash) via `PayoutCenter` em modal. Sem aba separada de "Alocar".
- **Opções (F4 parcial)** — widget **Renda de opções** (`OptionIncome.tsx`) no Resumo:
  prêmios realizados, prêmio aberto, **cobertura de covered call** e série mensal. Prêmio
  realizado também entra no ledger (`kind: option_premium`). A aba dedicada do módulo e o
  assignment→Position automático ainda pendentes.
- **Removido**: "Wallets" (info agora vive em Contas/Accounts) e "Holdings"
  (`PositionsManagePage` ficou sem rota; a gestão de posições é a aba live no Trading).

### Planejamento (âncora `planejamento`) — dashboard `/planejamento`
- **PlanningDashboardPage** — metas, safe available, fluxo mensal, projeção 90d + Forecast/
  Goals. Abas Resumo|Goals|Forecast|Marcos.
- **GoalsManagePage** — metas (editor + progresso).
- **ForecastPage** — 30/60/90 + Safe Available + gráfico de projeção.
- **FinancialJournalPage** ("Marcos") — eventos de vida sugeridos/confirmados.

### Market (âncora `market`) — dashboard `/market`
> Terminal de mercado **read-only** (não escreve saldo/ledger). Spec em
> `DOCS/10_MODULES/market/00-spec.md`. Dados: Yahoo (batch via proxy) + Brapi/CoinGecko.
> **Âncora única** (sidebar): Environment, Heatmap, Breadth, Movers, Macro, Juros & Vol,
> Notícias. Crypto, Session tape, Curves, Vol e Events saíram da barra (Curvas/Vol/Juros
> combinados em **Juros & Vol**; Crypto/Session tape/Events redirecionam). Sem divisores de grupo.
- **MarketDashboardPage** (`/market`, "Environment") — visão cross-asset por grupos
  (índices, setores, juros/crédito, câmbio, commodities, cripto), com **leitura do dia**
  (resumo textual), sparkline, variação e **regime de risco** (`buildRiskComposite`).
  UI `MarketOverview.tsx`.
- **MarketHeatmapPage** (`/market/heatmap`) — **um heatmap com seletor**:
  `Setores` (treemap setor→empresa por cap), `ETFs` (por categoria/AUM), `Temas` e
  `Fatores` (treemap de cestas; tamanho = nº de ativos). UI `MarketHeatmap.tsx`,
  `MarketEtfMap.tsx`, `MarketBasketHeatmap.tsx` + `treemap.ts`. Aba antiga `etf-map`
  redireciona para cá.
- **MarketBreadthPage** (`/market/breadth`) — **Breadth Hub**: explica o conceito e reúne
  amplitude (adv/dec, linha A/D, distribuição, volume), breadth por setor, **Temas** e
  **Fatores** em seções. UI `MarketBreadthHub.tsx`. Abas antigas `themes`/`factors`
  redirecionam para cá.
- **MarketMoversPage** (`/market/movers`) — maiores altas/baixas, mais negociadas (volume)
  e movimentos incomuns. UI `MarketMovers.tsx`.
- **Motor** `packages/lib/db/marketData.ts` + `marketBaskets.ts` — universos curados +
  `fetchMarketQuotes` (lote, cache offline-first, `stale`) + builders puros. Hook
  `useMarketData.js` (SWR + auto-refresh 60s, 1 fetch compartilhado por `MARKET_FULL_SYMBOLS`).
  Proxy `netlify/functions/yahoo-quote.ts` (modo batch `?symbols=&range=&interval=`).

#### Macro (dentro da âncora `market`)
> Painel macro **read-only**. Spec em `DOCS/10_MODULES/market/00-spec.md`. Dados: Yahoo
> (batch via proxy, range `1mo`/`1d`) + notícias RSS + calendário free.
> **Não é mais âncora própria:** vive nas abas do Market. Absorve o antigo Live
> (pulso de regime, alerts e breadth intraday no dashboard) e o antigo Crypto.
- **MacroDashboardPage** (`/macro`) — tela principal: **leitura do dia** (resumo),
  **pulso de risco** (ações/vol/crédito/dólar/juros), **alertas objetivos**, grupos de
  cartões (índices, juros/crédito, câmbio, commodities, cripto, vol) com sparkline,
  **breadth intraday** e **maiores movimentos**. UI `MacroDashboard.tsx`;
  `buildMacroDashboard`/`buildMacroSummary`/`buildMacroPulse`/`buildMacroMovers`
  (`macroDashboard.ts`) + `buildAlerts`/`buildIntradayBreadth` (`marketLive.ts`).
- **MacroNewsPage** (`/macro/news`) — notícias **curadas por importância** (keywords +
  fonte + recência), com filtros por tópico (macro/mercados/cripto/earnings), importância
  e busca. UI `MacroNews.tsx`; `rankNews`/`fetchNews` (`news.ts`); proxy
  `netlify/functions/news.ts` (RSS sem chave; Financial Juice plugável via `NEWS_EXTRA_FEED`).
  Doc: `04-news.md`.
- **MacroRatesVolPage** (`/macro/rates`, "Juros & Vol") — página única: juros & crédito
  (yields, HY/IG, stress), curva US Treasury (spreads + gráfico + pontos) e volatilidade
  (VIX, regime, estrutura a termo). UI `MacroRatesVol.tsx`; `buildRatesLiquidity`/
  `buildCreditStress`, `buildYieldCurve`/`buildYieldSpreads`, `buildVolRegime`.
  Rotas antigas `/macro/vol` e `/macro/curves` redirecionam para cá; `/macro/events`→`/macro/news`.
- **Removido da navegação:** `/macro/session-tape`, `/macro/crypto`, `/macro/vol`,
  `/macro/curves`, `/macro/events` (páginas antigas continuam no repo como redirect).
- **Motor** `packages/lib/db/marketMacro.ts` + `macroDashboard.ts` + `marketLive.ts` +
  `news.ts` — universos e builders puros. Compartilha `fetchMarketQuotes`/`useMarketData`
  (chaves `macro` e `macro-session`) e `useNews`.

### Scanner (âncora `scanner`) — `/scanner`
> Screener **read-only** configurável. Spec em `DOCS/10_MODULES/market/00-spec.md`.
> **Compartilha o MESMO fetch/cache do Market** (chave `market` + `MARKET_FULL_SYMBOLS`).
> **Só uma aba (Screener)** — sem barra de abas. O antigo grupo Live saiu da navegação
> (`/live*` redireciona para `/macro`, que já tem pulso, alerts e breadth intraday).
- **ScannerScreenerPage** (`/scanner`) — screener enxuto: presets, filtros essenciais
  (busca, universo, setor, direção), "Mais filtros" recolhido (variação, preço, volume, limite),
  regra em linguagem + ajuda recolhida, "Avançado" recolhido (fundamentos + campos
  personalizados), resultados ordenáveis e export CSV em botão-ícone. UI `MarketScreener.tsx`;
  `buildScreener`/`applyPreset` (`marketScanner.ts`). Métricas de 5d (`change5d`/`offHigh5d`/
  `offLow5d`) da série. **Linguagem de regras:** `screenerRules.ts` (`parseRule`/`evaluateRule`,
  `RULE_FIELDS`/`RULE_EXAMPLES`); referência em `DOCS/10_MODULES/market/01-scanner-rules.md`.
  **Fundamentos & Earnings:** `fundamentals.ts`, `FUNDAMENTAL_FIELDS`, feed plugável
  (`VITE_FUNDAMENTALS_ENDPOINT`; contrato em `02-fundamentals-feed.md`). **Campos personalizados:**
  `customFields.ts` persistentes em `localStorage`.
- **Live (removido da navegação)** — `LiveSetupboardPage` (`/live`), `LiveIntradayBreadthPage`
  (`/live/intraday-breadth`) e `LiveAlertsPage` (`/live/alerts`) redirecionam para `/macro`.
  UIs `packages/ui/market/Live*.tsx`; motor `marketLive.ts`.

### Relatórios (âncora `relatorios`) — `/reports`
- **ReportsPage** — cards (patrimônio/firm-6m/IR-6m) + barras firm×mês + tabela de
  fechamento 6m + CSV + imprimir. **Dívida:** v1 — falta evolução ano a ano, histórico de
  DARF, exposição cambial dedicada.

### Sistema (âncora `system`) — dashboard `/settings`
- **SettingsPage** — enxuto: status da sincronização automática Supabase (reconciliação 100%
  automática pela versão mais recente `updatedAt`, lápides de exclusão propagadas entre
  aparelhos, sem botões de conflito nem botão de sincronizar), backup extra Drive/Proton
  recolhido, moeda + taxa USD/BRL e conta (Sair). Sem export/import JSON `app-db v3` e sem
  estratégias/robôs/notificações aqui. **Regra:** config específica de módulo fica no módulo,
  não aqui.
- **NotificationsSettingsPage** (`/settings/notificacoes`) — regras de Ações/notificações
  (quais viram alerta na Home/gaveta) e Notificações push + resumo diário.
- **QuantowerPage** — bridge live + `ConnectionsManager` (conexões/associação de contas).
- **DataPage** — dados de demonstração.
- Abas: Settings | Notificações | Categorias de gastos | Quantower | Dados Teste.

## 4. Onde ficam as peças transversais

| Peça | Arquivo |
|---|---|
| Rotas + palette + atalhos + PWA | `main-app/src/App.jsx` |
| Fonte única de rotas/módulos/keywords | `main-app/src/navConfig.js` |
| Abas de módulo | `main-app/src/ModuleTabs.jsx` |
| Sidebar (clique → dashboard) | `main-app/src/Navbar.jsx` |
| Tema/glass/cards/tabs/print | `packages/ui/styles.css` |
| Toast | `packages/ui/Toast.tsx` |
| Command palette | `packages/ui/CommandPalette.tsx` |
| Onboarding / PWA flow / push | `main-app/src/Onboarding.jsx`, `usePwa.js`, `usePush.js` |
| Contexto financeiro (useFinance) | `packages/state/FinanceContext.jsx` |
| Snapshot do Command (Home) | `packages/state/CommandContext.jsx` |
| Fórmulas (única fonte) | `packages/lib/db/financialFormulas.ts` + `DOCS/02_STAGE1_DOMAIN/02_FINANCIAL_FORMULAS.md` |
| Motores | `packages/lib/db/*.ts` (ver tabela acima) |
| Testes dos motores | `packages/lib/db/__tests__/*.test.ts` |

## 5. Convenções de UI (obrigatórias)

- Mobile-first 360px; nada <10px; toque ≥40px (`min-height`).
- Cores só por variável CSS (`--brand`, `--green`…), nunca hex em componente novo.
- `aria-*` em tabs/grupos; toast (nunca `alert`); `ErrorBoundary` no shell.
- Cards: usar as classes do tema (`.card`, `.accentN`, gradiente) — não `rgba(255,255,255,0.02)`.
- Abas de módulo sempre via `<ModuleTabs module="..." />` (não escrever `ws-tabs` à mão).
- Container não calcula dinheiro; se faltar número, o motor precisa expor (não improvisar).

## 6. Como pedir melhoria (fluxo do agente)

1. `/agent module-page-improvements` + a rota (ex.: "melhore `/expenses`").
2. O agente lê este mapa, a spec do módulo (`DOCS/10_MODULES/<modulo>/`) e o
   `melhorias.md` do módulo; executa por item; marca `[x]`; roda `pnpm build:all` + testes.
3. Achados transversais vão para `DOCS/10_MODULES/shell-ux-foundation.md` (batch novo),
   nunca em doc solto.
