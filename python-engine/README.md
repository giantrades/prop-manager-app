# Python deterministic engine — vertical slice v0.1

First executable step of the Automation architecture described in
`DOCS/10_MODULES/strategy-research/01-python-engine.md`.

## What it does

- Loads the same JSON contract used by the app: `giantrades.strategy-rule.v1`
  (supports pasted object, wrapper with `spec`, markdown code fences/prose).
- Validates conditions, stop, targets, costs and risk fields.
- Runs a deterministic candle backtest:
  - conditions are evaluated only on closed history up to the signal bar (`bars[0..i]`);
  - entry fills on the **next bar open** with spread/slippage costs;
  - if stop and target are touched in the same bar, **stop is assumed first** (conservative);
  - supports stops `fixed`, `percent`, `atr`, `structure` (`swingLow/swingHigh/low(N)/high(N)`);
  - supports targets `rMultiple`, `fixed`, `fibExtension`, `structure` with `quantityPct` partial exits;
  - outputs win rate (excluding breakeven), avg R, profit factor, expectancy, net PnL,
    max drawdown, trades and engine/rule metadata.
- No network/DB calls; no broker credentials; never sends orders. Market data stays local.

## Condition DSL

Readable, safe expressions (no `eval`; AST is whitelisted):

```text
close > sma(close, 20) and volume > sma(volume, 20)
atr(14) > 0 and close > open and hour >= 13 and hour <= 20
```

- Bare `open/high/low/close/volume/hour/weekday` = current closed bar.
- Indexing is backward: `close[0]` current, `close[1]` previous closed bar.
- Functions: `sma`, `ema`, `atr`, `highest`, `lowest`, `abs`, `min`, `max`, `round`.
- Features only use bars `0..i`; no future bar exists in the evaluator at signal time.

## Usage

```bash
python -m engine validate --rule rule.json
python -m engine run --rule rule.json --candles candles.csv --tick-size 0.1 --out report.json
```

Candles accepted: JSON list / `{ \"bars\": [...] }` or CSV with columns
`time,open,high,low,close,volume` (time can be epoch seconds/ms or ISO UTC).

## Paper/shadow bot (NEVER sends orders)

Evaluates an approved RuleVersion on closed Quantower bars and records signals, paper
positions, partial targets, conservative stops, PnL and events under
`research-workspace/paper/<symbol>-<period>/` (`state.json` + `events.jsonl`).
It only calls `/status`, `/history`, `/bar` and `/quote`; it does not call any order or
position endpoint. Use `--once` for Windows Task Scheduler/cron.

```bash
# one polling cycle (useful in Task Scheduler / cron)
python -m engine paper --rule rule.json --tick-size 0.01 --once
# continuous local loop (default every 15s)
python -m engine paper --rule rule.json --tick-size 0.01 --interval 15
```

Token: `--token-file`, env `QT_BRIDGE_TOKEN`, or `%LOCALAPPDATA%\QuantowerBridge\token.txt`.
The default state dir is outside the app database and git-tracked source.

## Tests

```bash
python -m unittest discover -s tests -v
```

## Next increments

- Placeholder/reference stop invalidation and exact tick/bid-ask fills.
- DatasetManifest + Parquet/DuckDB cache and paginated collector.
- Walk-forward/train-validation-test split and multiple-attempt registry.
- BacktestRun persistence (summary to Supabase; heavy artifacts local/Storage).
- Python automation runner consuming `giantrades.automation-config.v1` + approved
  `RuleVersion`, paper/shadow first, event log, broker adapter with idempotent orders.
