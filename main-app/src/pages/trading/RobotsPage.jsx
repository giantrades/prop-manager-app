import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Pencil, Plus, Save, Trash2, X } from 'lucide-react';
import { useFinance } from '@apps/state';
import { useToast } from '@apps/ui/Toast';
import { fmtMoney } from '@apps/ui/currency';
import {
  MIN_SAMPLE,
  createRobotExecutionConfig,
  deleteRobotClean,
  pickCurrentRuleVersion,
  robotPerformance,
} from '@apps/lib/db';
import ModuleTabs from '../../ModuleTabs';
import './strategyManagement.css';

const STATUS_OPTIONS = [
  ['draft', 'Rascunho'],
  ['paper', 'Paper'],
  ['live', 'Live'],
  ['paused', 'Pausado'],
  ['stopped', 'Parado'],
];
const STATUS_LABEL = Object.fromEntries(STATUS_OPTIONS);

const EMPTY_FORM = {
  name: '',
  strategyId: '',
  accountId: '',
  capital: '',
  status: 'draft',
  symbol: '',
  timeframe: '',
  maxRiskPerTradePct: '',
  maxDailyLossPct: '',
  notes: '',
};

function makeId(prefix) {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return `${prefix}-${crypto.randomUUID()}`;
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
function parseNumeric(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return undefined;
  const parsed = Number(raw.replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : undefined;
}
function pct(value) {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  return `${(Number(value) * 100).toFixed(1)}%`;
}
function rLabel(value) {
  if (value == null || !Number.isFinite(Number(value))) return '—';
  const n = Number(value);
  return `${n >= 0 ? '+' : ''}${n.toFixed(2)}R`;
}
function pfLabel(pf) {
  if (pf === 'infinity') return '∞';
  if (pf === 'n/a' || pf == null) return 'n/a';
  return Number(pf).toFixed(2);
}
function safeStem(value) {
  return String(value || 'robot').trim().replace(/[^a-z0-9_-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'robot';
}

export default function RobotsPage() {
  const finance = useFinance();
  const { toast } = useToast();
  const navigate = useNavigate();
  const [data, setData] = useState({ robots: [], strategies: [], accounts: [], trades: [], ruleVersions: [] });
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState(EMPTY_FORM);
  const [editing, setEditing] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleteCandidate, setDeleteCandidate] = useState(null);

  const load = useCallback(async () => {
    if (!finance?.ds) return;
    try {
      const [robots, strategies, accounts, trades, ruleVersions] = await Promise.all([
        finance.ds.robots.list(),
        finance.ds.strategies.list(),
        finance.ds.accounts.list(),
        finance.ds.trades.list(),
        finance.ds.strategyRules.list(),
      ]);
      setData({ robots, strategies, accounts, trades, ruleVersions });
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Falha ao carregar robôs.', { type: 'error' });
    } finally {
      setLoading(false);
    }
  }, [finance, toast]);

  useEffect(() => { load(); }, [load]);

  const strategyNameById = useMemo(() => new Map(data.strategies.map((item) => [item.id, item.name])), [data.strategies]);
  const accountNameById = useMemo(() => new Map(data.accounts.map((item) => [item.id, item.name])), [data.accounts]);

  const cards = useMemo(() => data.robots
    .map((robot) => {
      const perf = robotPerformance(robot, data.trades);
      const strategy = data.strategies.find((item) => item.id === robot.strategyId) || null;
      const account = data.accounts.find((item) => item.id === robot.accountId) || null;
      const rules = data.ruleVersions.filter((rule) => rule.strategyId === robot.strategyId);
      const currentRule = pickCurrentRuleVersion(rules);
      const readiness = createRobotExecutionConfig({ robot, strategy, ruleVersion: currentRule, account }).readiness;
      return { robot, perf, strategy, account, currentRule, readiness };
    })
    .sort((a, b) => String(a.robot.name || '').localeCompare(String(b.robot.name || ''))), [data]);

  const totals = useMemo(() => {
    const capital = data.robots.reduce((sum, robot) => sum + (Number(robot.capital) || 0), 0);
    const pnl = cards.reduce((sum, item) => sum + (Number(item.perf.realizedPnL) || 0), 0);
    const active = data.robots.filter((robot) => robot.status === 'paper' || robot.status === 'live').length;
    return { capital, pnl, active, trades: data.trades.filter((trade) => trade.robotId).length };
  }, [data, cards]);

  const resetForm = useCallback(() => {
    setForm(EMPTY_FORM);
    setEditing(null);
  }, []);

  const startEdit = (robot) => {
    setEditing(robot.id);
    setShowForm(true);
    setForm({
      name: robot.name || '',
      strategyId: robot.strategyId || '',
      accountId: robot.accountId || '',
      capital: robot.capital == null ? '' : String(robot.capital),
      status: robot.status || 'draft',
      symbol: robot.symbol || '',
      timeframe: robot.timeframe || '',
      maxRiskPerTradePct: robot.maxRiskPerTradePct == null ? '' : String(robot.maxRiskPerTradePct),
      maxDailyLossPct: robot.maxDailyLossPct == null ? '' : String(robot.maxDailyLossPct),
      notes: robot.notes || '',
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const saveRobot = async (event) => {
    event?.preventDefault?.();
    if (!finance?.ds) return;
    const name = form.name.trim();
    const capital = parseNumeric(form.capital);
    if (!name) {
      toast('Informe o nome do robô.', { type: 'warn' });
      return;
    }
    if (!Number.isFinite(capital) || capital < 0) {
      toast('Informe um capital alocado válido (maior ou igual a zero).', { type: 'warn' });
      return;
    }
    setSaving(true);
    try {
      const now = new Date().toISOString();
      const existing = editing ? data.robots.find((item) => item.id === editing) : null;
      const payload = {
        ...(existing || {}),
        id: existing?.id || makeId('robot'),
        name,
        strategyId: form.strategyId || undefined,
        accountId: form.accountId || undefined,
        capital,
        status: form.status,
        symbol: form.symbol.trim() || undefined,
        timeframe: form.timeframe.trim() || undefined,
        maxRiskPerTradePct: parseNumeric(form.maxRiskPerTradePct),
        maxDailyLossPct: parseNumeric(form.maxDailyLossPct),
        notes: form.notes.trim() || undefined,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        deviceId: finance.ds.deviceId,
        version: existing?.version || 0,
      };
      await finance.ds.robots.put(payload);
      await load();
      resetForm();
      setShowForm(false);
      toast(existing ? 'Robô atualizado.' : 'Robô cadastrado.', { type: 'ok' });
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Falha ao salvar robô.', { type: 'error' });
    } finally {
      setSaving(false);
    }
  };

  const exportPythonConfig = (card) => {
    const config = createRobotExecutionConfig({
      robot: card.robot,
      strategy: card.strategy,
      ruleVersion: card.currentRule,
      account: card.account,
    });
    const blob = new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `giantrades-robot-${safeStem(card.robot.name)}.json`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(
      card.readiness.readyForPaper
        ? 'Config Python exportada: pronta para paper (regra aprovada + capital).'
        : 'Config Python exportada com pendências — falta estratégia, regra aprovada ou capital.',
      { type: card.readiness.readyForPaper ? 'ok' : 'warn' },
    );
  };

  const removeRobot = async (robot) => {
    if (!finance?.ds) return;
    try {
      const result = await deleteRobotClean(finance.ds, robot.id);
      setDeleteCandidate(null);
      if (editing === robot.id) {
        resetForm();
        setShowForm(false);
      }
      await load();
      toast(`Robô removido. ${result.unlinkedTrades.length} trade(s) ficaram sem robô vinculado.`, { type: 'ok' });
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Falha ao remover robô.', { type: 'error' });
    }
  };

  return (
    <div className="cmd-page sg-page">
      <div className="cmd-page-head">
        <div>
          <h1 className="cmd-page-title">Automation</h1>
          <p className="sg-subtitle">Plano de controle dos robôs Python: estratégia, conta, capital alocado e resultado derivado dos trades vinculados.</p>
        </div>
        <div className="cmd-actions">
          <button type="button" className="cmd-refresh" onClick={() => { resetForm(); setShowForm((value) => !value); }}>
            {showForm ? <X size={15} aria-hidden="true" /> : <Plus size={15} aria-hidden="true" />} {showForm ? 'Fechar formulário' : 'Novo robô'}
          </button>
        </div>
      </div>
      <ModuleTabs module="trading" />

      <section className="card sg-notice" aria-label="Limites de execução">
        <strong>Plano de controle — robôs Python executam via API/ponte autorizada</strong>
        <p>
          Este cadastro registra status, estratégia, conta e capital de referência. O PnL e o retorno vêm apenas de trades
          que você vincular ao robô (campo “Robô” em Trades); capital aqui não altera saldo de conta. O executor Python
          deverá consumir a RuleVersion aprovada e registrar sinais/ordens/fills de volta no control plane — nenhuma ordem
          é enviada por esta tela.
        </p>
      </section>

      <div className="sg-stats" aria-label="Resumo de robôs">
        <div className="sg-stat"><span>Robôs</span><strong>{data.robots.length}</strong></div>
        <div className="sg-stat"><span>Ativos (paper/live)</span><strong>{totals.active}</strong></div>
        <div className="sg-stat"><span>Capital alocado</span><strong>{fmtMoney(totals.capital)}</strong></div>
        <div className="sg-stat"><span>PnL vinculado</span><strong className={totals.pnl >= 0 ? 'sg-pos' : 'sg-neg'}>{fmtMoney(totals.pnl)}</strong></div>
        <div className="sg-stat"><span>Trades vinculados</span><strong>{totals.trades}</strong></div>
      </div>

      {showForm && (
        <section className="card sg-form-card" aria-label="Formulário de robô">
          <div className="sg-section-head">
            <h2>{editing ? 'Editar robô' : 'Novo robô'}</h2>
            {editing && <button type="button" className="sg-btn" onClick={() => { resetForm(); setShowForm(false); }}>Cancelar edição</button>}
          </div>
          <form className="sg-form" onSubmit={saveRobot}>
            <div className="sg-form-grid">
              <label className="sg-field">
                <span>Nome *</span>
                <input value={form.name} onChange={(event) => setForm((f) => ({ ...f, name: event.target.value }))} placeholder="Ex.: Robô Rompimento MGC" aria-label="Nome do robô" />
              </label>
              <label className="sg-field">
                <span>Estratégia</span>
                <select value={form.strategyId} onChange={(event) => setForm((f) => ({ ...f, strategyId: event.target.value }))} aria-label="Estratégia do robô">
                  <option value="">Sem estratégia</option>
                  {data.strategies.map((strategy) => <option key={strategy.id} value={strategy.id}>{strategy.name}</option>)}
                </select>
              </label>
              <label className="sg-field">
                <span>Conta</span>
                <select value={form.accountId} onChange={(event) => setForm((f) => ({ ...f, accountId: event.target.value }))} aria-label="Conta do robô">
                  <option value="">Sem conta vinculada</option>
                  {data.accounts.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
                </select>
              </label>
              <label className="sg-field">
                <span>Capital alocado *</span>
                <input inputMode="decimal" value={form.capital} onChange={(event) => setForm((f) => ({ ...f, capital: event.target.value }))} placeholder="Ex.: 10000" aria-label="Capital alocado ao robô" />
              </label>
              <label className="sg-field">
                <span>Status</span>
                <select value={form.status} onChange={(event) => setForm((f) => ({ ...f, status: event.target.value }))} aria-label="Status do robô">
                  {STATUS_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <label className="sg-field">
                <span>Símbolo</span>
                <input value={form.symbol} onChange={(event) => setForm((f) => ({ ...f, symbol: event.target.value }))} placeholder="/MGCG27:XCEC" aria-label="Símbolo do robô" />
              </label>
              <label className="sg-field">
                <span>Timeframe</span>
                <input value={form.timeframe} onChange={(event) => setForm((f) => ({ ...f, timeframe: event.target.value }))} placeholder="5m, 15m…" aria-label="Timeframe do robô" />
              </label>
              <label className="sg-field">
                <span>Risco máx. por trade (%)</span>
                <input inputMode="decimal" value={form.maxRiskPerTradePct} onChange={(event) => setForm((f) => ({ ...f, maxRiskPerTradePct: event.target.value }))} aria-label="Risco máximo por trade em percentual" />
              </label>
              <label className="sg-field">
                <span>Perda máx. diária (%)</span>
                <input inputMode="decimal" value={form.maxDailyLossPct} onChange={(event) => setForm((f) => ({ ...f, maxDailyLossPct: event.target.value }))} aria-label="Perda máxima diária em percentual" />
              </label>
              <label className="sg-field sg-span-2">
                <span>Notas</span>
                <textarea rows={2} value={form.notes} onChange={(event) => setForm((f) => ({ ...f, notes: event.target.value }))} aria-label="Notas do robô" />
              </label>
            </div>
            <div className="sg-form-actions">
              <button type="submit" className="btn" disabled={saving}><Save size={16} aria-hidden="true" /> {saving ? 'Salvando…' : 'Salvar robô'}</button>
            </div>
          </form>
        </section>
      )}

      {loading ? (
        <div className="sg-empty" role="status">Carregando robôs…</div>
      ) : cards.length === 0 ? (
        <div className="sg-empty">Nenhum robô cadastrado. Use “Novo robô” e vincule uma estratégia e um capital de referência.</div>
      ) : (
        <div className="sg-grid">
          {cards.map(({ robot, perf, strategy, account, currentRule, readiness }) => {
            const strategyName = robot.strategyId ? (strategyNameById.get(robot.strategyId) || robot.strategyId) : null;
            const accountName = robot.accountId ? (accountNameById.get(robot.accountId) || robot.accountId) : null;
            return (
              <article className="card sg-card" key={robot.id}>
                <div className="sg-card-head">
                  <div>
                    <span className={`sg-status sg-robot-status-${robot.status}`}>{STATUS_LABEL[robot.status] || robot.status}</span>
                    <h3>{robot.name}</h3>
                    <span className="sg-meta-line">Estratégia: {strategyName || '—'}</span>
                    <span className="sg-meta-line">Conta: {accountName || '—'}{robot.symbol ? ` · ${robot.symbol}` : ''}{robot.timeframe ? ` · ${robot.timeframe}` : ''}</span>
                    <span className={`sg-status ${readiness.readyForPaper ? 'sg-status-live' : 'sg-status-paused'}`} style={{ marginTop: 5 }}>
                      {readiness.readyForPaper ? 'Pronto para paper' : 'Pendências para paper'}
                    </span>
                  </div>
                  <div className="sg-card-actions">
                    <button type="button" className="sg-icon-btn" onClick={() => startEdit(robot)} aria-label={`Editar robô ${robot.name}`} title="Editar"><Pencil size={15} aria-hidden="true" /></button>
                    {deleteCandidate === robot.id ? (
                      <>
                        <button type="button" className="sg-text-btn sg-danger" onClick={() => removeRobot(robot)}>Confirmar</button>
                        <button type="button" className="sg-text-btn" onClick={() => setDeleteCandidate(null)}>Cancelar</button>
                      </>
                    ) : (
                      <button type="button" className="sg-icon-btn sg-danger" onClick={() => setDeleteCandidate(robot.id)} aria-label={`Excluir robô ${robot.name}`} title="Excluir"><Trash2 size={15} aria-hidden="true" /></button>
                    )}
                  </div>
                </div>

                <div className="sg-metrics-block">
                  <div className="sg-metrics-title">
                    <strong>Desempenho vinculado</strong>
                    {perf.n > 0 && perf.n < MIN_SAMPLE && <span className="sg-warn-badge">amostra insuficiente (n&lt;{MIN_SAMPLE})</span>}
                    {perf.n === 0 && <span className="sg-muted-badge">sem trades vinculados</span>}
                  </div>
                  <div className="sg-metrics-grid">
                    <div className="sg-metric"><span>Capital</span><strong>{fmtMoney(robot.capital)}</strong></div>
                    <div className="sg-metric"><span>PnL</span><strong className={perf.realizedPnL >= 0 ? 'sg-pos' : 'sg-neg'}>{fmtMoney(perf.realizedPnL)}</strong></div>
                    <div className="sg-metric"><span>Retorno</span><strong className={(perf.returnPct || 0) >= 0 ? 'sg-pos' : 'sg-neg'}>{pct(perf.returnPct)}</strong></div>
                    <div className="sg-metric"><span>Trades</span><strong>{perf.n}</strong></div>
                    <div className="sg-metric"><span>Winrate</span><strong>{perf.n ? pct(perf.winRate) : '—'}</strong></div>
                    <div className="sg-metric"><span>Avg R</span><strong>{perf.n ? rLabel(perf.avgR) : '—'}</strong></div>
                    <div className="sg-metric"><span>PF</span><strong>{perf.n ? pfLabel(perf.profitFactor) : '—'}</strong></div>
                    <div className="sg-metric"><span>Expectancy</span><strong>{perf.n ? fmtMoney(perf.expectancy) : '—'}</strong></div>
                  </div>
                </div>

                <div className="sg-catalog-row">
                  <span>Regra vigente: {currentRule ? `${currentRule.ruleVersion} (${currentRule.status === 'validated' ? 'aprovada' : currentRule.status})` : '—'}</span>
                  <span>Risco/trade: {robot.maxRiskPerTradePct != null ? `${robot.maxRiskPerTradePct}%` : '—'}</span>
                  <span>Perda diária máx.: {robot.maxDailyLossPct != null ? `${robot.maxDailyLossPct}%` : '—'}</span>
                </div>
                {!readiness.readyForPaper && (
                  <p className="sg-rule-hint">
                    Checklist: estratégia {readiness.hasStrategy ? 'ok' : 'pendente'} · regra aprovada {readiness.hasApprovedRule ? 'ok' : 'pendente'} · capital {readiness.hasCapital ? 'ok' : 'pendente'}.
                  </p>
                )}
                {robot.notes && <p className="sg-description">{robot.notes}</p>}

                <div className="sg-card-footer">
                  <button type="button" className="sg-btn" onClick={() => exportPythonConfig({ robot, strategy, account, currentRule, readiness })}>Config Python</button>
                  <button type="button" className="sg-btn" onClick={() => navigate('/trades')}>Vincular trades</button>
                  <button type="button" className="sg-btn" onClick={() => navigate('/strategies')}>Ver estratégias</button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
