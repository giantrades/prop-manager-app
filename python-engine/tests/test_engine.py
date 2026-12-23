from __future__ import annotations

import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from engine.backtest import run_backtest
from engine.contracts import RuleError, load_rule
from engine.expressions import compile_condition, evaluate_conditions
from engine.importer import normalize_bars
from engine.paper import PaperBot, PaperRunner
from engine.__main__ import main as cli_main


def make_rule(**overrides):
    rule = {
        "schemaVersion": "giantrades.strategy-rule.v1",
        "version": "v7",
        "label": "Teste",
        "dataset": {"symbol": "XAUUSD", "timeframe": "1m", "marketType": "cfd"},
        "entry": {"direction": "long", "conditions": ["close > open"]},
        "parameters": {},
        "stop": {"type": "fixed", "value": 2},
        "targets": [{"type": "rMultiple", "value": 1, "quantityPct": 100}],
        "risk": {"riskPerTradePct": 0.5},
        "costs": {"spreadTicks": 0, "slippageTicks": 0, "commission": 0},
    }
    rule.update(overrides)
    return rule


def bar(time, open_, high, low, close, volume=100):
    return {"time": time, "open": open_, "high": high, "low": low, "close": close, "volume": volume}


BASE_BARS = [
    bar(60, 100, 101, 99, 100),
    bar(120, 100, 103, 99, 102),  # green -> signal at index 1
    bar(180, 102, 104.5, 101, 103),  # entry next open; target 104 hit; no stop
    bar(240, 101, 104.5, 100.5, 104),  # green -> signal at index 3
    bar(300, 102, 103, 99.5, 99.5),  # entry next open; stop 100 hit
]


class ContractsTests(unittest.TestCase):
    def test_loads_markdown_wrapped_ai_rule_and_versions(self):
        body = json.dumps(make_rule(), ensure_ascii=False)
        wrapped = f"Aqui está:\n\n```json\n{body}\n```\n\nRevise."
        rule = load_rule(wrapped)
        self.assertEqual(rule.rule_version, "v7")
        self.assertEqual(rule.label, "Teste")
        self.assertEqual(rule.spec["entry"]["conditions"], ["close > open"])

    def test_rejects_invalid_rule_missing_conditions_or_targets(self):
        invalid = make_rule(entry={"direction": "long", "conditions": []})
        text = json.dumps(invalid)
        with self.assertRaises(RuleError) as ctx:
            load_rule(text)
        self.assertIn("entry.conditions", str(ctx.exception))
        invalid_targets = make_rule(targets=[])
        with self.assertRaises(RuleError):
            load_rule(json.dumps(invalid_targets))
        bad_direction = make_rule(entry={"direction": "sideways", "conditions": ["close > open"]})
        with self.assertRaises(RuleError):
            load_rule(json.dumps(bad_direction))


class ImportTests(unittest.TestCase):
    def test_tick_volume_fallback_when_feed_has_only_ticks(self):
        bars = normalize_bars([
            {"time": "2026-12-18T10:00:00Z", "open": 1, "high": 2, "low": 0.5, "close": 1.5, "volume": 0, "ticks": 1234},
            {"time": "2026-12-18T10:05:00Z", "open": 1.5, "high": 2, "low": 1, "close": 1.8, "volume": 0, "ticks": 99},
        ])
        self.assertEqual(bars[0]["volume"], 1234)
        self.assertEqual(bars[0]["ticks"], 1234)
        self.assertEqual(bars[1]["volume"], 99)
        csv_bars = normalize_bars([{"time": 60, "open": "1", "high": "2", "low": "0.5", "close": "1.5", "volume": "", "ticks": "777"}])
        self.assertEqual(csv_bars[0]["volume"], 777)


class ExpressionTests(unittest.TestCase):
    def test_indicators_are_causal_and_offset_indexing_works(self):
        bars = [
            bar(60, 1, 1, 1, 1),
            bar(120, 2, 2, 2, 2),
            bar(180, 3, 3, 3, 4),
        ]
        self.assertFalse(evaluate_conditions(["close > sma(close, 3)"], bars, 1))
        self.assertTrue(evaluate_conditions(["close > sma(close, 3)"], bars, 2))
        self.assertTrue(evaluate_conditions(["close[1] < close and close[2] < close[1]"], bars, 2))
        self.assertEqual(evaluate_conditions(["close[1] < close"], bars, 0), False)
        # Only bars up to index are exposed: future bars never affect the signal.
        future = bars + [bar(240, 100, 100, 100, 100)]
        self.assertTrue(evaluate_conditions(["close > sma(close, 3)"], future, 2))

    def test_rejects_unsafe_expressions_and_negative_offsets(self):
        with self.assertRaises(RuleError):
            compile_condition("__import__('os').system('echo x')")
        with self.assertRaises(RuleError):
            compile_condition("close[-1] > open")
        with self.assertRaises(RuleError):
            compile_condition("eval('1')")


class BacktestTests(unittest.TestCase):
    def test_conservative_same_bar_stop_wins_over_target(self):
        bars = [
            bar(60, 100, 101, 99, 101),  # green -> signal
            bar(120, 102, 110, 99, 108),  # entry at 102, stop 100 and target 104 hit same bar
            bar(180, 108, 109, 107, 108),
        ]
        report = run_backtest(load_rule(json.dumps(make_rule())), bars)
        self.assertEqual(len(report["trades"]), 1)
        trade = report["trades"][0]
        self.assertEqual(trade["exitReason"], "stop")
        self.assertEqual(trade["exitPrice"], 100.0)
        self.assertEqual(trade["resultNet"], -2.0)
        self.assertEqual(trade["resultR"], -1.0)
        self.assertEqual(report["metrics"]["winRate"], 0.0)

    def test_enters_on_next_bar_open_and_computes_metrics(self):
        rule = load_rule(json.dumps(make_rule()))
        report = run_backtest(rule, BASE_BARS)
        self.assertEqual(report["schemaVersion"], "giantrades.backtest-report.v1")
        self.assertEqual(len(report["trades"]), 2)
        first, second = report["trades"]
        self.assertEqual(first["signalAt"], "1970-01-01T00:02:00Z")
        self.assertEqual(first["entryAt"], "1970-01-01T00:03:00Z")
        self.assertEqual(first["entryPrice"], 102.0)
        self.assertEqual(first["exitReason"], "targets")
        self.assertEqual(first["resultNet"], 2.0)
        self.assertEqual(first["resultR"], 1.0)
        self.assertEqual(second["exitReason"], "stop")
        self.assertEqual(second["resultNet"], -2.0)
        self.assertEqual(second["resultR"], -1.0)
        metrics = report["metrics"]
        self.assertEqual(metrics["n"], 2)
        self.assertEqual(metrics["wins"], 1)
        self.assertEqual(metrics["losses"], 1)
        self.assertEqual(metrics["winRate"], 0.5)
        self.assertEqual(metrics["profitFactor"], 1.0)
        self.assertEqual(metrics["avgR"], 0.0)
        self.assertEqual(metrics["netPnl"], 0.0)

    def test_future_bars_do_not_change_past_signals(self):
        rule = load_rule(json.dumps(make_rule()))
        original = run_backtest(rule, BASE_BARS)
        changed_bars = [dict(item) for item in BASE_BARS]
        changed_bars[4] = bar(300, 500, 600, 499, 550)
        changed = run_backtest(rule, changed_bars)
        self.assertEqual(original["trades"][0]["signalAt"], changed["trades"][0]["signalAt"])
        self.assertEqual(original["trades"][0]["entryAt"], changed["trades"][0]["entryAt"])
        self.assertEqual(original["trades"][0]["entryPrice"], changed["trades"][0]["entryPrice"])
        self.assertEqual(original["trades"][0]["resultNet"], changed["trades"][0]["resultNet"])

    def test_costs_and_fibonacci_extension_targets(self):
        fib_rule = make_rule(
            targets=[{"type": "fibExtension", "value": 1.0, "quantityPct": 100}],
            parameters={"lookbackBars": 2},
            costs={"spreadTicks": 0, "slippageTicks": 0, "commission": 1},
        )
        bars = [
            bar(60, 100, 101, 99, 100),
            bar(120, 100, 110, 99, 109),  # range 11 over lookbackBars=20; signal green
            bar(180, 109, 125, 108, 120),  # entry 109; target 109 + 11*1.0 = 120 hit
        ]
        report = run_backtest(load_rule(json.dumps(fib_rule)), bars)
        trade = report["trades"][0]
        self.assertEqual(trade["exitReason"], "targets")
        self.assertEqual(trade["resultNet"], 10.0)  # +11 gross - 1 commission
        self.assertEqual(trade["resultR"], round(10.0 / 2.0, 4))

        atr_rule = make_rule(stop={"type": "atr", "value": 1.5}, parameters={"atrPeriod": 2})
        atr_report = run_backtest(load_rule(json.dumps(atr_rule)), BASE_BARS)
        self.assertGreaterEqual(len(atr_report["trades"]), 1)

    def test_cli_validate_and_run(self):
        with tempfile.TemporaryDirectory() as tmp:
            rule_path = Path(tmp) / "rule.json"
            candles_path = Path(tmp) / "candles.json"
            out_path = Path(tmp) / "report.json"
            rule_path.write_text(json.dumps(make_rule()), encoding="utf-8")
            candles_path.write_text(json.dumps({"bars": BASE_BARS}), encoding="utf-8")
            self.assertEqual(cli_main(["validate", "--rule", str(rule_path)]), 0)
            self.assertEqual(cli_main(["run", "--rule", str(rule_path), "--candles", str(candles_path), "--out", str(out_path)]), 0)
            report = json.loads(out_path.read_text(encoding="utf-8"))
            self.assertEqual(report["engineVersion"], "python-engine-0.1.0")
            self.assertEqual(report["metrics"]["n"], 2)


class PaperRunnerTests(unittest.TestCase):
    def test_paper_bot_opens_and_closes_target_then_persists(self):
        with tempfile.TemporaryDirectory() as tmp:
            rule = load_rule(json.dumps(make_rule()))
            bot = PaperBot(rule, "XAUUSD", "5m", tmp)
            bot.seed_history([BASE_BARS[0]])
            first = bot.process_closed_bar(BASE_BARS[1])
            self.assertTrue(first["processed"])
            self.assertIn("paper_entry", first["actions"])
            self.assertIsNotNone(bot.state["openPosition"])
            second = bot.process_closed_bar(BASE_BARS[2])
            self.assertIn("paper_target", second["actions"])
            self.assertIsNone(bot.state["openPosition"])
            self.assertEqual(len(bot.state["trades"]), 1)
            trade = bot.state["trades"][0]
            self.assertEqual(trade["exitReason"], "targets")
            self.assertEqual(trade["resultNet"], 2.0)
            self.assertEqual(trade["resultR"], 1.0)
            duplicate = bot.process_closed_bar(BASE_BARS[2])
            self.assertFalse(duplicate["processed"])
            reloaded = PaperBot(rule, "XAUUSD", "5m", tmp)
            self.assertEqual(len(reloaded.state["trades"]), 1)
            events = (Path(tmp) / "events.jsonl").read_text(encoding="utf-8")
            self.assertIn("paper_signal", events)
            self.assertIn("paper_closed", events)
            self.assertIn("heartbeat", events)

    def test_paper_bot_stop_wins_when_stop_and_target_hit_same_bar(self):
        with tempfile.TemporaryDirectory() as tmp:
            rule = load_rule(json.dumps(make_rule()))
            bot = PaperBot(rule, "XAUUSD", "5m", tmp)
            bot.seed_history([BASE_BARS[0]])
            bot.process_closed_bar(BASE_BARS[1])  # entry 102, stop 100, target 104
            close_bar = bar(180, 102, 105, 99, 101)
            result = bot.process_closed_bar(close_bar)
            self.assertIn("paper_stop", result["actions"])
            self.assertEqual(bot.state["openPosition"], None)
            self.assertEqual(bot.state["trades"][0]["exitReason"], "stop")
            self.assertEqual(bot.state["trades"][0]["resultNet"], -2.0)

    def test_paper_runner_never_enters_old_signals_during_seed(self):
        class FakeClient:
            def status(self):
                return {"online": True}
            def history(self, symbol, period, limit=1500):
                return BASE_BARS[:2]
            def hot_bars(self, symbol, period, limit=5):
                return [BASE_BARS[1]], False
            def quote(self, symbol):
                return {"bid": 101.9, "ask": 102.1, "last": 102.0}

        with tempfile.TemporaryDirectory() as tmp:
            rule = load_rule(json.dumps(make_rule()))
            bot = PaperBot(rule, "XAUUSD", "5m", tmp)
            runner = PaperRunner(bot, FakeClient())
            result = runner.once()
            self.assertEqual(result["processedBars"], 0)
            self.assertIsNone(bot.state["openPosition"])
            # Next newly closed bar can produce a signal and enter paper.
            next_bar = bar(240, 103, 105, 102, 104.5)
            result2 = bot.process_closed_bar(next_bar, {"bid": 104.4, "ask": 104.6})
            self.assertIn("paper_entry", result2["actions"])
            self.assertAlmostEqual(bot.state["openPosition"]["rawEntry"], 104.5)


if __name__ == "__main__":
    unittest.main()
