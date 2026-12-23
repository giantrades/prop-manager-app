# Strategy Research — Motor determinístico, backtest e robôs Python

> Complemento do `00-spec.md`. Define a arquitetura alvo para tirar o Research Lab do
> protótipo e ligar **estratégias → RuleVersion → features/backtest → robô Python**.
> Nada aqui autoriza envio de ordem real: execução demo/live exige os gates abaixo.
>
> **Estado atual, faltas, roadmap F0–F10 e comandos/ prompts para a próxima IA:** ver
> `02-handoff-completo.md`.

## 1. Divisão de responsabilidades

| Camada | Responsável | Responsabilidade |
|---|---|---|
| Plano de controle | App web (main-app) | Estratégias, RuleVersions, aprovação humana, catálogo de exemplos, cards/métricas, Robôs/Automation, dashboards. |
| Persistência de controle | Supabase (Postgres + RLS) | `strategies`, `robots`, `strategy_rules`, `trades`, `accounts` etc. Só o dono lê/escreve (`auth.uid() = user_id`). |
| Dados brutos de mercado | Serviço local Python | Cache particionado (Parquet/DuckDB/SQLite) fora do IndexedDB; candles/ticks/bid-ask por símbolo/timeframe, fonte, timezone, gaps. |
| Motor determinístico | Python (`research_engine`) | Features point-in-time, DSL de condições, gatilhos, stops/alvos, regras de custo/fill. Mesmo código para backtest, paper e live. |
| Backtest | Python (`backtest_engine`) | Varredura histórica evento a evento, treino/validação/teste, walk-forward, relatório por RuleVersion. |
| Execução | Python (`automation_runner`) | Robôs Python consomem RuleVersion aprovada, enviam ordens pela integração autorizada (bridge Quantower ou SDK do broker), registram tudo. |
| IA | LLM via backend local autenticado (ou fluxo manual JSON) | Analisa `giantrades.strategy-agent.v1` + relatórios; devolve rascunho `giantrades.strategy-rule.v1`; nunca escreve direto em produção nem envia ordens. |

## 2. Contratos compartilhados

1. **`giantrades.strategy-rule.v1`** — já implementado no app (`packages/lib/db/strategyRules.ts`).
   Versão da regra fica em `ruleVersion` (`v1`, `v2`...) no registro local/Supabase; o JSON
   externo pode usar `version` para a versão da regra.
2. **`giantrades.strategy-agent.v1`** — já implementado (`strategyAgent.ts`): estratégia +
   regras + exemplos + trades + robôs + métricas + `aiGuidance`.
3. **Features/gatilhos executáveis** — próxima evolução do contrato: cada condição textual
   deve virar uma expressão validada de um catálogo determinístico (ex.: `close > highest(high, 20)[-1]`,
   `atr(14) < threshold`, `session == 'NY'`). O JSON da RuleVersion guarda parâmetros e
   referências; o motor registra `engineVersion` e `featureSetVersion` no resultado.
4. **BacktestRun** — `id`, `strategyId`, `ruleVersion`, `datasetId/datasetManifest`,
   `engineVersion`, período, custos, split temporal, trades simulados, equity curve, métricas,
   status, criado em. Resultado deve ser reproduzível a partir da mesma RuleVersion + dataset.
5. **OperationEvent (event log append-only)** — `eventId`, `signalId`, `strategyId`,
   `ruleVersion`, `robotId`, `accountId`, `symbol`, `eventType` (`signal`, `risk_reject`,
   `order_intent`, `order_sent`, `order_rejected`, `fill`, `partial_fill`, `position_modify`,
   `exit`, `heartbeat`, `error`), timestamps, preço, quantidade, custos, slippage, latência,
   payload JSON com features disponíveis no instante da decisão. É a fonte para auditar robô
   e alimentar a próxima iteração da IA.

## 3. Persistência e sincronização

- **App ↔ Supabase**: `strategies`, `robots`, `strategy_rules` agora sincronizam via
  `supabaseSync.ts` (tabelas snake_case; JSONB preserva camelCase interno). Migration
  `supabase/migrations/023_strategies_automation.sql` já aplicada no projeto remoto em
  2026-12-19 (a tabela legada `strategies` existente foi preservada/adequada: `rules` convertido
  para TEXT e colunas novas adicionadas). O app precisa de sessão autenticada para sync; no modo
  local owner (sem login) o sync continua no-op. Use Settings → Sincronização → Enviar este
  aparelho para subir dados locais existentes.
- **Supabase continua protegido por RLS** (`auth.uid() = user_id`) e `trades`, `accounts`,
  etc. já seguem o mesmo padrão. `researchExamples` (barras OHLCV + JPEG em base64) permanece
  local-only no MVP: não colocar blobs grandes no Postgres. Próximo desenho: tabela de
  metadados + artefatos no Supabase Storage por usuário, ou sincronização via serviço Python.
- **Dados de mercado/backtests/eventos**: fora do app-db; no serviço Python (Postgres/Supabase
  dedicado, Parquet/DuckDB local ou Storage). Nunca duplicar séries de ticks no IndexedDB.
- **Chaves**: `service_role`/API keys de broker só no backend Python. O browser só recebe
  dados filtrados por RLS; bots usam credenciais próprias de curta duração quando possível.

## 4. Como construir o motor determinístico (Python)

Estrutura sugerida (pacote `python-engine/`):
- `contracts/rule.py` — Pydantic models espelhando `StrategyRuleSpec` + validação.
- `data/manifest.py` — DatasetManifest (símbolo, venue/fonte, timeframe, timezone, tipo de
  preço, session, tick size, gaps, contrato/CFD) e leitura Parquet/DuckDB.
- `features/registry.py` — catálogo versionado de features point-in-time (ATR, EMA/VWAP,
  volume relativo, swings, sessão, Fibo, padrões de candle). Cada feature declara janelas
  necessárias e usa somente barras/dados disponíveis até `decisionTime`; proibido olhar
  `high/low/close` da barra da decisão antes de fechar.
- `triggers/engine.py` — avalia a RuleVersion aprovada barra a barra, gerando `Signal`
  imutável com `availableAt`, features usadas, preço de referência, stop inicial, alvos e
  invalidação.
- `sim/execution.py` — modelo de fills: spread, comissão, slippage, fills parciais, stop/alvo
  no mesmo candle (regra conservadora ou ticks), time-stop, risco por trade e limites.
- `sim/backtest.py` — percorre o dataset em ordem cronológica, chama o motor de gatilhos e o
  simulador, nunca reutiliza barras futuras para decidir, gera trades/equity/métricas.
- `sim/report.py` — win rate (exclui breakeven), Avg R, PF, expectancy, drawdown, distribuição
  de R, por direção/sessão/regime, n e custos; separar treino/validação/teste e walk-forward.
- `live/runner.py` — mesmo `triggers/execution`, fonte de dados em tempo real, envia sinais ao
  broker adapter com `clientOrderId` idempotente, riscos/kill switch, reconciliação e event log.

Implementação atual (`python-engine/engine/paper.py`, v0.1): `PaperBot`/`PaperRunner`/CLI
`python -m engine paper`. Monitora barras fechadas do Quantower via `/history`, `/bar` e
`/quote`, usa a mesma DSL/stop/alvos do backtest, mantém posição paper, alvos parciais,
stop conservador, PnL/R e grava `state.json` + `events.jsonl` (prefixo `giantrades.operation-event.v1`)
em `research-workspace/paper/<symbol>-<period>/`. **Não chama nenhum endpoint de ordem/posição.**
Uso: `python -m engine paper --rule rule.json --tick-size 0.01 --once` (agendável) ou
`--interval 15` (loop local). `--once` foi feito para Windows Task Scheduler/cron/VPS.

Regra de ouro: **uma única implementação do gatilho** para backtest/paper/live. Se o backtest
for em Python e o robô fizer outra lógica, o resultado não vale.

## 5. Etapas de execução e gates

- **E0 — Controle e contratos (feito)**: estratégias, RuleVersion, aprovação, pacote agente,
  Supabase sync preparado (`023`), Automation/Python como plano de controle.
- **E1 — Dados de mercado**: coletor histórico/tempo real (CFDs primeiro; futuros licenciados
  depois), cache Parquet/DuckDB, DatasetManifest, validação de gaps/timezone/tick size.
- **E2 — Feature/trigger engine**: implementar DSL/catálogo e testes de no-lookahead; rodar
  sobre exemplos do catálogo e comparar sinais com anotações humanas/AI.
- **E3 — Backtest walk-forward**: simulação completa com custos e regra conservadora; salvar
  BacktestRun; só então permitir aprovar RuleVersion como "validada para paper".
- **E4 — Agente IA de melhoria**: backend local lê `strategy-agent` + BacktestRuns, propõe
  novas RuleVersions; crítico red-team; validação de schema; aprovação humana; registrar
  todas as tentativas. LLM nunca decide ordem em tempo real.
- **E5 — Paper/shadow Python**: robô conectado ao feed, gera sinais e grava OperationEvents
  sem enviar ordens; comparar com backtest e medir atraso/spread real.
- **E6 — Demo/live Python**: adapter de execução (bridge Quantower ou SDK do broker), limites
  de capital/risco, kill switch, idempotência, reconciliação, monitoramento; só após E3/E5
  aprovados. Toda operação vira OperationEvent e realimenta o ciclo.

## 5b. Como introduzir um estudo com outra IA (acesso local)

Fluxo recomendado enquanto não existe API/MCP local:

1. No app: catálogo de exemplos + estratégia + RuleVersion -> exportar `Pacote Agente IA`
   (`giantrades.strategy-agent.v1`) e/ou o JSON da regra.
2. A IA pesquisadora lê o pacote + dados locais (`python-engine/` e arquivos de candles) e
   devolve uma proposta em `giantrades.strategy-rule.v1` (condições DSL, parâmetros, stop,
   alvos, custos e hipótese). A IA não grava no banco nem executa ordens.
3. Outra IA (crítica/red-team) revisa lookahead, overfitting e ambiguidades.
4. O humano importa o JSON em Estratégias (ou arquivo) -> validação -> rascunho -> aprovação.
5. O motor Python valida/roda o backtest (`python -m engine run`) sobre candles locais e
   devolve `giantrades.backtest-report.v1`; todas as tentativas devem ser registradas.
6. Só versão validada segue para paper/shadow no Quantower. Eventos e fills voltam ao
   workspace local e, em resumo, ao Supabase.

Para colaboração contínua com IA que tem acesso a arquivos/MCP, criar um workspace local
estável fora do app-db, por exemplo:

```text
research-workspace/
  datasets/          # Parquet/DuckDB/JSON de candles e manifests
  strategies/        # exports strategy-agent (JSON somente leitura para agentes)
  rules/approved/    # RuleVersions aprovadas (JSON)
  rules/drafts/      # propostas de IA/humano
  backtests/         # relatórios/artefatos
  agent-inbox/       # propostas novas para revisão humana
  agent-outbox/      # resultados/telemetria para agentes
```

Agentes escrevem apenas em `agent-inbox/`/`drafts` e leem `datasets/`, `strategies/`,
`rules/approved/`; o humano/Python promove. Quando virar serviço, expor uma API local
autenticada (ou MCP) com o mesmo contrato; nunca dar `service_role` do Supabase nem
credenciais do Quantower a um agente. Dados grandes (candles/ticks/eventos brutos) ficam
nesse workspace/Storage local; Supabase guarda só o plano de controle e resumos.

## 6. Como os agentes consomem o volume crescente

- Nunca enviar séries brutas gigantes para a LLM. O motor determinístico resume/calcula as
  features e agrega métricas; o agente recebe o pacote compacto `strategy-agent` + relatórios
  de BacktestRun + amostras selecionadas (trades vencedores/perdedores/breakeven/outliers e
  trechos de contexto).
- Para muitos exemplos, usar consultas/recuperação local (feature store/DB) e selecionar
  casos representativos; manter IDs e `availableAt` em tudo para auditar lookahead.
- Saída de qualquer agente é selalu JSON validado contra o schema; se inválido, não entra.
  Mudança de regra = nova `ruleVersion`, nunca alteração silenciosa da versão aprovada.
- Guardar todas as tentativas (inclusive as rejeitadas) para medir multiple testing/overfitting.
