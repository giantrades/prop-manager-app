"""CLI: python -m engine run --rule rule.json --candles candles.json --out report.json"""

from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

from .backtest import run_backtest
from .contracts import RuleError, load_rule_file
from .importer import load_bars_file
from .paper import BridgeClient, BridgeError, PaperBot, PaperRunner, _default_state_dir, _resolve_token


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="python -m engine", description="GianTrades deterministic research backtest engine")
    sub = parser.add_subparsers(dest="command", required=True)
    validate = sub.add_parser("validate", help="Validate a giantrades.strategy-rule.v1 JSON file")
    validate.add_argument("--rule", required=True)
    run = sub.add_parser("run", help="Run a candle backtest for a rule JSON")
    run.add_argument("--rule", required=True)
    run.add_argument("--candles", required=True, help="JSON or CSV candles file")
    run.add_argument("--out", help="Output report JSON path (prints when omitted)")
    run.add_argument("--tick-size", type=float, default=0.0)
    run.add_argument("--initial-equity", type=float, default=10000.0)
    run.add_argument("--quantity", type=float, default=1.0)
    paper = sub.add_parser("paper", help="Run paper/shadow monitoring on Quantower bridge (NEVER sends orders)")
    paper.add_argument("--rule", required=True)
    paper.add_argument("--symbol", help="Override rule dataset.symbol")
    paper.add_argument("--period", help="Override rule dataset.timeframe")
    paper.add_argument("--bridge-url", default="http://127.0.0.1:8787")
    paper.add_argument("--token-file", help="Bridge token file (or QT_BRIDGE_TOKEN env)")
    paper.add_argument("--state-dir", help="Local state/events directory (default research-workspace/paper/...)")
    paper.add_argument("--tick-size", type=float, default=0.0)
    paper.add_argument("--initial-equity", type=float, default=10000.0)
    paper.add_argument("--quantity", type=float, default=1.0)
    paper.add_argument("--interval", type=float, default=15.0, help="Polling seconds in continuous mode")
    paper.add_argument("--once", action="store_true", help="Run one poll cycle (for scheduler/cron)")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        rule = load_rule_file(args.rule)
        if args.command == "validate":
            payload = {
                "ok": True,
                "ruleVersion": rule.rule_version,
                "label": rule.label,
                "conditions": rule.spec["entry"]["conditions"],
                "targets": len(rule.spec["targets"]),
            }
            print(json.dumps(payload, ensure_ascii=False, indent=2))
            return 0
        if args.command == "paper":
            symbol = args.symbol or rule.spec["dataset"].get("symbol")
            period = args.period or rule.spec["dataset"].get("timeframe")
            if not symbol or not period:
                raise RuleError("Informe --symbol/--period ou dataset.symbol/dataset.timeframe na regra.")
            token = _resolve_token(None, args.token_file)
            client = BridgeClient(args.bridge_url, token)
            state_dir = Path(args.state_dir) if args.state_dir else _default_state_dir(symbol, period)
            bot = PaperBot(
                rule, symbol, period, state_dir,
                tick_size=args.tick_size,
                initial_equity=args.initial_equity,
                quantity=args.quantity,
            )
            runner = PaperRunner(bot, client)
            if args.once:
                print(json.dumps(runner.once(), ensure_ascii=False, indent=2))
                return 0
            print(f"Paper/shadow iniciado para {symbol} {period} (rule {rule.rule_version}); estado: {state_dir}", flush=True)
            try:
                while True:
                    try:
                        result = runner.once()
                        print(json.dumps(result["summary"], ensure_ascii=False), flush=True)
                    except BridgeError as error:
                        bot._event("bridge_error", error=str(error))
                        print(json.dumps({"ok": False, "error": str(error)}, ensure_ascii=False), file=sys.stderr, flush=True)
                    time.sleep(max(1.0, float(args.interval)))
            except KeyboardInterrupt:
                print("Paper/shadow interrompido pelo usuário.", flush=True)
                return 0
        bars = load_bars_file(args.candles)
        report = run_backtest(rule, bars, {
            "tick_size": args.tick_size,
            "initial_equity": args.initial_equity,
            "quantity": args.quantity,
        })
        text = json.dumps(report, ensure_ascii=False, indent=2)
        if args.out:
            Path(args.out).write_text(text, encoding="utf-8")
        else:
            print(text)
        return 0
    except (RuleError, BridgeError, OSError, json.JSONDecodeError) as error:
        print(json.dumps({"ok": False, "error": str(error)}, ensure_ascii=False), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
