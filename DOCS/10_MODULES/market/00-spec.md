# MÓDULO — Market (terminal de mercado, estilo Bloomberg)

> "App separado" de **mercado**: painéis cross-asset com data feeds ao vivo para
> leitura de contexto antes de operar. Não escreve saldo/ledger — é **read-only**.
> Motor de dados próprio (`packages/lib/db/marketData.ts`); casca própria
> (`packages/ui/market/*` + `main-app/src/pages/market/*`).

## Decisões do dono

- **Stack de dados: grátis** — Yahoo Finance (via proxy serverless `netlify/functions/yahoo-quote.ts`,
  batch) para equities/ETFs/índices/juros/FX/commodities/cripto; Brapi (B3) e CoinGecko (cripto)
  continuam via `priceService`. Macro usa os mesmos yields do Yahoo (sem FRED/key); FRED e
  COT ficam como opcionais se houver chave fonte paga.
- **Entrega: vertical slice primeiro** — shell do módulo + Market (Environment / Heatmap / Movers)
  completo e polido; demais abas expandidas em rodadas seguintes.
- **Local: novo módulo na sidebar "Market"** (`/market`), com sub-abas via `ModuleTabs`.

## Sub-áreas

| Área | Rota | O que faz |
|---|---|---|
| Environment | `/market` | Painel cross-asset por grupos + leitura do dia + regime de risco |
| Heatmap | `/market/heatmap` | **Seletor**: Setores (treemap cap), ETFs (AUM), Temas e Fatores (treemap de cestas) |
| Breadth | `/market/breadth` | **Hub de amplitude**: adv/dec, linha A/D, distribuição, volume, breadth por setor + Temas + Fatores |
| Movers | `/market/movers` | Maiores altas/baixas, mais negociadas (volume) e movimentos incomuns |

## O que já existe (✅)

- **Motor** `packages/lib/db/marketData.ts` + `marketBaskets.ts`:
  - Universos curados: `MARKET_GROUPS` (Environment), `SECTORS` + `CONSTITUENTS` (~150 ações
    por setor GICS), `THEMES` (~20 cestas), `FACTORS` (8 cestas de estilo), `ETF_CATEGORIES`
    (8 categorias de ETF), `MARKET_FULL_SYMBOLS` (fetch compartilhado por todas as abas).
  - `fetchMarketQuotes(symbols, {range, interval})` — lote com chunking (60/chamada),
    cache memória + localStorage (offline-first, marca `stale`), tolerante a lote falho.
  - Builders **puros** (testados): `buildOverview`, `buildRiskComposite`, `buildHeatmap`,
    `buildBreadth`, `buildBreadthDetail`, `buildMovers`, `buildThemes`, `buildFactors`, `buildEtfMap`.
- **Proxy** `netlify/functions/yahoo-quote.ts` — modo BATCH (`?symbols=&range=&interval=`)
  além do SINGLE legado; concorrência limitada (10) e cache CDN.
- **UI** `packages/ui/market/`: `MarketOverview`, `MarketHeatmap`, `MarketEtfMap`,
  `MarketBasketHeatmap`, `MarketBreadthHub`, `MarketMovers`, `Sparkline`, `treemap.ts`
  (`squarify`), `useElementWidth.ts`, `marketUi.ts` (formatters/cores/CSS).
  As abas antigas `themes`/`factors`/`etf-map` foram absorvidas (redirects).
- **Containers** `main-app/src/pages/market/*` + hook `main-app/src/useMarketData.js` (SWR por
  chave + auto-refresh 60s, pausa com aba oculta; 1 fetch compartilhado).

## Macro (módulo próprio — ✅)

> Virou âncora própria na sidebar (`macro`) para não estourar a fileira de abas do Market.
> Mesmo motor de fetch (`fetchMarketQuotes`) e hook (`useMarketData`).

| Área | Rota | O que faz |
|---|---|---|
| Dashboard | `/macro` | Tela principal: leitura do dia, pulso de risco, alertas, grupos cross-asset com sparkline, breadth intraday e movers |
| News | `/macro/news` | Notícias curadas por importância (keywords + fonte + recência), filtros por tópico/importância/busca |
| Session tape | `/macro/session-tape` | Intraday (barras de 5 min) normalizado no open da sessão |
| Crypto | `/macro/crypto` | Painel cripto (majors) com KPIs, tiles e tabela |
| Rates & liquidity | `/macro/rates` | Yields do Treasury + ETFs de duration/crédito + stress de crédito (HY vs Treasury) |
| Vol regime | `/macro/vol` | VIX + estrutura a termo (9D/VIX/3M/6M), contango/backwardation e regime |
| Curves | `/macro/curves` | Curva US Treasury (3M/5Y/10Y/30Y) + spreads 10y−3m / 30y−10y / 10y−5y |
| Events | `/macro/events` | Calendário econômico do mês (alta importância) via fonte free |

- **Motor** `packages/lib/db/marketMacro.ts` — universos `MACRO_SYMBOLS`, `CROSS_ASSET`,
  `SESSION_TAPE`, `RATE_ROWS`, `YIELD_POINTS` + builders puros `buildCrossAssetSeries`
  (normaliza base 100, forward-fill, granularidade `day`/`5m`), `buildYieldCurve`,
  `buildYieldSpreads`, `buildRatesLiquidity`, `buildCreditStress`, `buildVolRegime`.
- **UI** `packages/ui/market/`: `MacroDashboard` (tela principal), `MacroNews`,
  `CryptoOverview`, `MacroCrossAsset` (Session tape), `MacroRates`, `MacroVol`,
  `MacroCurves`, `MacroEvents`.
- **Containers** `main-app/src/pages/macro/*` (+ `pages/crypto/CryptoOverviewPage.jsx`);
  fetch compartilhado pelas chaves `macro` (range `1mo`/`1d`) e `macro-session`
  (range `1d`/`5m`); notícias por `useNews`.
- **Dashboard** `packages/lib/db/macroDashboard.ts` — `buildMacroDashboard`, `buildMacroSummary`,
  `buildMacroPulse`, `buildMacroMovers`. Absorve o antigo **Live** (`buildAlerts` +
  `buildIntradayBreadth` de `marketLive.ts`) e o antigo **Crypto** (aba própria).
- **Limitações (honestas):** sem FRED (chave) — juros vêm dos yields do Yahoo; sem 2Y no
  feed grátis (curva usa 3M/5Y/10Y/30Y); **Crypto positioning / COT** exigem fonte paga e
  ficaram de fora (não inventamos dado).

## Live (absorvido pelo Macro — ✅)

> A âncora `live` foi **removida**: Setupboard virou o **pulso/leitura do dia**, Intraday
> breadth virou a seção **Sessão (intraday)** e Alerts virou a seção **Alertas objetivos**
> no dashboard `/macro`. Reduz abas e junta "o que está acontecendo agora" num só lugar.
>
> O motor `packages/lib/db/marketLive.ts` continua: `sma`, `sessionChangePct`,
> `buildSetupboard`, `buildIntradayBreadth`, `buildAlerts` (usado pelo Macro).
> Rotas antigas `/live*` redirecionam para `/macro`.

## Scanner (módulo próprio — ✅)

> Âncora `scanner`. **Reusa o fetch do Market** (chave `market`) → trocar Market↔Scanner é
> instantâneo; o screener só filtra/ordena o que já está em cache.

| Área | Rota | O que faz |
|---|---|---|
| Screener | `/scanner` | Screener estilo mercado: presets (Gainers/Losers/Volume/Movers/Near 5d high-low), filtros (universo, setor, direção, variação mín./máx., preço mín./máx., volume mín., busca), ordenação por coluna, limite e export CSV |

- **Motor** `packages/lib/db/marketScanner.ts` — `ScreenerFilters`/`DEFAULT_SCREENER_FILTERS`,
  `SCREENER_PRESETS`/`applyPreset` e `buildScreener(quotes, filters)`:
  - universos `stocks` (S&P-like), `sectors` (SPDR), `baskets` (temas/fatores/ETF) e `all`
    (tudo rastreado) com dedupe; filtro por setor GICS;
  - métricas de 5d por série: `change5d`, `high5d`, `low5d`, `offHigh5d`, `offLow5d`;
  - ordenação por variação (1d/5d/abs), volume, preço e distância de high/low (nulos no fim);
  - retorna `matched`, `universeTotal` e `withData` (cobertura).
- **UI** `packages/ui/market/MarketScreener.tsx` — presets, filtros, cabeçalhos ordenáveis,
  tabela com scroll horizontal no mobile e botão **CSV**. Container
  `main-app/src/pages/scanner/ScannerScreenerPage.jsx` persiste os filtros em
  `localStorage` (`scanner:filters:v1`).
- **Linguagem de regras (DSL)** `packages/lib/db/screenerRules.ts` — você escreve o scan em
  texto (`change > 2% AND volume > 1M`, `sector = tech AND absChange > 3%`,
  `symbol in (…) AND price between 10 and 500`). Parser recursivo + avaliador puros
  (`parseRule`/`evaluateRule`), com erros amigáveis; `buildScreener` aplica a regra **em cima**
  dos filtros e devolve `ruleError` (regra inválida é ignorada, não quebra o scan). Guia no app
  (a partir de `RULE_FIELDS`/`RULE_EXAMPLES`) + referência em `01-scanner-rules.md`.
  O editor tem **destaque de sintaxe** (`highlightRule`): campos, conectores, operadores,
  números e strings em cores diferentes.
- **Fundamentos & Earnings (seção separada)** — segunda caixa de regras com campos próprios
  (`FUNDAMENTAL_FIELDS`: `pe`, `forwardpe`, `eps`, `marketcap`, `divyield`, `beta`,
  `earningsindays`, `revenuegrowth`, `profitmargin`, `avgvolume`, `high52w`, `low52w`).
  Combina por AND com a regra técnica. Feed **pluggável** (`packages/lib/db/fundamentals.ts`):
  sem `VITE_FUNDAMENTALS_ENDPOINT`, a UI mostra “Aguardando feed” (nunca inventa dado).
  Contrato externo em `02-fundamentals-feed.md`.
- **Campos personalizados** — o usuário define expressões numéricas (`packages/lib/db/customFields.ts`:
  `+ - * /`, `abs/min/max/round`, built-ins + fundamentos + custom anteriores) e usa o id como
  campo normal. Persistidos em `localStorage` (`scanner:custom-fields:v1`).
- **Limitação honesta:** o feed grátis (Yahoo) não traz open/gap/RVOL por barra; o universo é
  o rastreado (S&P-like + setores + cestas), não a bolsa inteira.

## Crypto (absorvido pelo Macro — ✅)

> A aba agora é **Macro → Crypto** (`/macro/crypto`); a âncora `crypto` foi removida.
> Motor `packages/lib/db/marketCrypto.ts` (`CRYPTO_MAJORS`/`buildCryptoBoard`) e UI
> `CryptoOverview.tsx` continuam. Rota antiga `/crypto` redireciona.

## Roadmap (próximos passos)

1. **Options** — reusa `options.ts` (módulo Trading) — link/camada no Macro/Market.
2. **Feeds self-implementáveis** — FRED CSV (liquidez), CFTC COT, Treasury oficial, SEC EDGAR.
3. **Live plus** (opcional) — Dealer gamma (feed de opções) e alertas com toast.
4. **Integrações** — alertas de preço de posições (`getFiredAlerts`) no Macro (Alerts) e
   overlay "meus ativos" no Market/Scanner.
5. **Feeds premium** — B3 tempo real, opções/gregas, fundamentos com estimates, notícias
   low-latency (ver `03-feeds.md`).

## Fórmulas / regras

- Nenhum cálculo de mercado na tela: tudo em `marketData.ts` (builders puros).
- `changePct` é **fração** (0.01 = +1%); formatação só na UI (`fmtPct`).
- Cores por variável CSS (`--green`/`--red`), nunca hex em componente novo.
- Mobile-first 360px: heatmap vira blocos empilhados por setor abaixo de 640px.
- Feed indisponível ⇒ estado `stale` explícito (usa cache); nunca tela mentirosa.

## Testes

`packages/lib/db/__tests__/marketData.test.ts` — chunking, fetch em lote (mock), tolerância a
falha, e os builders (`buildOverview`, `buildRiskComposite`, `buildHeatmap`, `buildBreadth`,
`buildBreadthDetail`, `buildMovers`).
`packages/lib/db/__tests__/marketBaskets.test.ts` — `buildThemes`, `buildFactors`, `buildEtfMap`
e `MARKET_FULL_SYMBOLS`.
`packages/lib/db/__tests__/marketMacro.test.ts` — `buildCrossAssetSeries` (normalização,
forward-fill, granularidade `5m`), `buildYieldCurve`/`buildYieldSpreads` (inversão),
`buildRatesLiquidity`, `buildCreditStress`, `buildVolRegime` (contango/backwardation).
`packages/lib/db/__tests__/marketLive.test.ts` — `sma`, `sessionChangePct`, `buildSetupboard`
(RISK-ON/RISK-OFF/NEUTRAL), `buildIntradayBreadth`, `buildAlerts` (disparo e mercado calmo).
`packages/lib/db/__tests__/macroDashboard.test.ts` — `buildMacroDashboard` (grupos/yields),
`buildMacroSummary` (bp de juros), `buildMacroPulse` (RISK-ON/OFF) e `buildMacroMovers`.
`packages/lib/db/__tests__/news.test.ts` — score/dedupe/ranking da curadoria e cliente do feed.
`packages/lib/db/__tests__/marketScanner.test.ts` — `buildScreener` (universos, filtros de
direção/variação/preço/volume/setor/busca, ordenação/limite, métricas de 5d, `withData`,
integração com a DSL), `applyPreset` e `buildCryptoBoard` (adv/dec/média).
`packages/lib/db/__tests__/screenerRules.test.ts` — parser/avaliador da linguagem (campos,
aliases, %, k/M/B, `between`/`in`/`contains`, AND/OR/NOT, nulos e erros amigáveis), campos
derivados de 5d e o lexer de destaque (`highlightRule`).
`packages/lib/db/__tests__/customFields.test.ts` — expressões (operações, funções, encadeamento,
divisão por zero, ids reservados/inválidos/duplicados, erro de ciclo).
`packages/lib/db/__tests__/fundamentals.test.ts` — normalização (camelCase/snake_case/earnings
timestamp), %, dias até earnings, mapa por símbolo e feed (`not_configured`/ok/vazio/HTTP falho).
O `marketScanner.test.ts` cobre a integração (fundamentos + custom + regra separada).
