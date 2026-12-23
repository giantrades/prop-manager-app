import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Pencil, Plus, Save, Trash2, X } from 'lucide-react';
import { useFinance } from '@apps/state';
import { useToast } from '@apps/ui/Toast';
import { fmtMoney } from '@apps/ui/currency';
import {
  MIN_SAMPLE,
  createStrategyAgentPacket,
  createStrategyRuleTemplate,
  deleteTradingStrategyClean,
  nextRuleVersion,
  parseStrategyRuleJson,
  pickCurrentRuleVersion,
  researchCatalogStats,
  robotPerformance,
  strategyMetrics,
} from '@apps/lib/db';
import ModuleTabs from '../../ModuleTabs';
import './strategyManagement.css';

const STATUS_OPTIONS = [
  ['research', 'Pesquisa'],
  ['backtest', 'Backtest'],
  ['paper', 'Paper'],
  ['live', 'Live'],
  ['paused', 'Pausada'],
  ['retired', 'Arquivada'],
];
const STATUS_LABEL = Object.fromEntries(STATUS_OPTIONS);
const RULE_STATUS_LABEL = {
  draft: 'Rascunho',
  testing: 'Em teste',
  validated: 'Aprovada',
  rejected: 'Rejeitada',
  archived: 'Arquivada',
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
  return String(value || 'strategy').trim().replace(/[^a-z0-9_-]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'strategy';
}
function aiMetricRows(ai) {
  if (!ai) return [];
  const rows = [];
  if (ai.sampleSize != null) rows.push(['Amostra (n)', String(ai.sampleSize)]);
  if (ai.winRatePct != null) rows.push(['Win rate', `${Number(ai.winRatePct).toFixed(1)}%`]);
  if (ai.avgR != null) rows.push(['Avg R', rLabel(ai.avgR)]);
  if (ai.profitFactor != null) rows.push(['Profit factor', Number(ai.profitFactor).toFixed(2)]);
  if (ai.expectancy != null) rows.push(['Expectancy', fmtMoney(ai.expectancy)]);
  return rows;
}

const EMPTY_FORM = {
  name: '',
  description: '',
  thesis: '',
  rules: '',
  timeframe: '',
  symbols: '',
  status: 'research',
  tags: '',
  aiReview: '',
  aiSampleSize: '',
  aiWinRatePct: '',
  aiAvgR: '',
  aiProfitFactor: '',
  aiExpectancy: '',
  aiNotes: '',
};

export default function StrategiesPage() {
  const finance = useFinance();
  const { toast } = useToast();
  const navigate = useNavigate();
  const [data, setData] = useState({ strategies: [], trades: [], examples: [], robots: [], ruleVersions: [] });
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState(EMPTY_FORM);
  const [editing, setEditing] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleteCandidate, setDeleteCandidate] = useState(null);
  const [ruleEditorFor, setRuleEditorFor] = useState(null);
  const [ruleJson, setRuleJson] = useState('');
  const [ruleVersionLabel, setRuleVersionLabel] = useState('');
  const [ruleSource, setRuleSource] = useState('ai_import');
  const [savingRule, setSavingRule] = useState(false);

  const load = useCallback(async () => {
    if (!finance?.ds) return;
    try {
      const [strategies, trades, examples, robots, ruleVersions] = await Promise.all([
        finance.ds.strategies.list(),
        finance.ds.trades.list(),
        finance.ds.researchExamples.list(),
        finance.ds.robots.list(),
        finance.ds.strategyRules.list(),
      ]);
      setData({ strategies, trades, examples, robots, ruleVersions });
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Falha ao carregar estratégias.', { type: 'error' });
    } finally {
      setLoading(false);
    }
  }, [finance, toast]);

  useEffect(() => { load(); }, [load]);

  const cards = useMemo(() => data.strategies
    .map((strategy) => {
      const metrics = strategyMetrics(strategy.id, data.trades);
      const catalog = researchCatalogStats(data.examples, strategy.id);
      const robots = data.robots.filter((robot) => robot.strategyId === strategy.id);
      const robotPerformanceRows = robots.map((robot) => ({ robot, perf: robotPerformance(robot, data.trades) }));
      const robotCapital = robots.reduce((sum, robot) => sum + (Number(robot.capital) || 0), 0);
      const robotPnl = robotPerformanceRows.reduce((sum, item) => sum + (Number(item.perf.realizedPnL) || 0), 0);
      const rules = data.ruleVersions
        .filter((rule) => rule.strategyId === strategy.id)
        .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
      const currentRule = pickCurrentRuleVersion(rules);
      return { strategy, metrics, catalog, robots: robotPerformanceRows, robotCapital, robotPnl, rules, currentRule };
    })
    .sort((a, b) => String(a.strategy.name || '').localeCompare(String(b.strategy.name || ''))), [data]);

  const totals = useMemo(() => ({
    strategies: data.strategies.length,
    trades: data.trades.filter((trade) => trade.strategyId).length,
    examples: data.examples.filter((example) => example.strategyId).length,
    robots: data.robots.filter((robot) => robot.strategyId).length,
  }), [data]);

  const resetForm = useCallback(() => {
    setForm(EMPTY_FORM);
    setEditing(null);
  }, []);

  const startEdit = (strategy) => {
    const ai = strategy.aiReportedMetrics || {};
    setEditing(strategy.id);
    setShowForm(true);
    setForm({
      name: strategy.name || '',
      description: strategy.description || '',
      thesis: strategy.thesis || '',
      rules: strategy.rules || '',
      timeframe: strategy.timeframe || '',
      symbols: (strategy.symbols || []).join(', '),
      status: strategy.status || 'research',
      tags: (strategy.tags || []).join(', '),
      aiReview: strategy.aiReview || '',
      aiSampleSize: ai.sampleSize == null ? '' : String(ai.sampleSize),
      aiWinRatePct: ai.winRatePct == null ? '' : String(ai.winRatePct),
      aiAvgR: ai.avgR == null ? '' : String(ai.avgR),
      aiProfitFactor: ai.profitFactor == null ? '' : String(ai.profitFactor),
      aiExpectancy: ai.expectancy == null ? '' : String(ai.expectancy),
      aiNotes: ai.notes || '',
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const saveStrategy = async (event) => {
    event?.preventDefault?.();
    if (!finance?.ds) return;
    const name = form.name.trim();
    if (!name) {
      toast('Informe o nome da estratégia.', { type: 'warn' });
      return;
    }
    setSaving(true);
    try {
      const now = new Date().toISOString();
      const existing = editing ? data.strategies.find((item) => item.id === editing) : null;
      const symbols = form.symbols.split(',').map((item) => item.trim()).filter(Boolean);
      const tags = form.tags.split(',').map((item) => item.trim().toLowerCase()).filter(Boolean);
      const aiMetrics = {
        sampleSize: parseNumeric(form.aiSampleSize),
        winRatePct: parseNumeric(form.aiWinRatePct),
        avgR: parseNumeric(form.aiAvgR),
        profitFactor: parseNumeric(form.aiProfitFactor),
        expectancy: parseNumeric(form.aiExpectancy),
        notes: form.aiNotes.trim() || undefined,
      };
      const hasAiMetrics = Object.entries(aiMetrics).some(([key, value]) => key !== 'notes' && value !== undefined) || Boolean(aiMetrics.notes);
      const payload = {
        ...(existing || {}),
        id: existing?.id || makeId('strategy'),
        name,
        description: form.description.trim() || undefined,
        thesis: form.thesis.trim() || undefined,
        rules: form.rules.trim() || undefined,
        timeframe: form.timeframe.trim() || undefined,
        symbols,
        status: form.status,
        tags,
        aiReview: form.aiReview.trim() || undefined,
        aiReviewUpdatedAt: form.aiReview.trim()
          ? (existing?.aiReview?.trim() === form.aiReview.trim() ? existing.aiReviewUpdatedAt || now : now)
          : undefined,
        aiReportedMetrics: hasAiMetrics
          ? { ...aiMetrics, informedAt: existing?.aiReportedMetrics?.informedAt || now }
          : undefined,
        createdAt: existing?.createdAt || now,
        updatedAt: now,
        deviceId: finance.ds.deviceId,
        version: existing?.version || 0,
      };
      await finance.ds.strategies.put(payload);
      await load();
      resetForm();
      setShowForm(false);
      toast(existing ? 'Estratégia atualizada.' : 'Estratégia criada.', { type: 'ok' });
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Falha ao salvar estratégia.', { type: 'error' });
    } finally {
      setSaving(false);
    }
  };

  const removeStrategy = async (strategy) => {
    if (!finance?.ds) return;
    try {
      const result = await deleteTradingStrategyClean(finance.ds, strategy.id);
      setDeleteCandidate(null);
      if (editing === strategy.id) {
        resetForm();
        setShowForm(false);
      }
      await load();
      toast(`Estratégia removida. Desvinculados: ${result.unlinkedTrades.length} trade(s), ${result.unlinkedExamples.length} exemplo(s), ${result.unlinkedRobots.length} robô(s); ${result.removedRules.length} regra(s) removida(s).`, { type: 'ok' });
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Falha ao remover estratégia.', { type: 'error' });
    }
  };

  const openRuleEditor = (strategy) => {
    if (ruleEditorFor === strategy.id) {
      setRuleEditorFor(null);
      return;
    }
    const existing = data.ruleVersions.filter((rule) => rule.strategyId === strategy.id);
    const version = nextRuleVersion(existing, strategy.id);
    setRuleEditorFor(strategy.id);
    setRuleVersionLabel(version);
    setRuleSource('ai_import');
    setRuleJson(JSON.stringify({ ...createStrategyRuleTemplate(strategy), version }, null, 2));
  };

  const saveRuleImport = async (strategy) => {
    if (!finance?.ds) return;
    const parsed = parseStrategyRuleJson(ruleJson);
    if (!parsed.ok || !parsed.spec) {
      toast(parsed.errors.slice(0, 3).join(' ') || 'Regra inválida.', { type: 'warn' });
      return;
    }
    const existing = data.ruleVersions.filter((rule) => rule.strategyId === strategy.id);
    const version = ruleVersionLabel.trim() || parsed.version || nextRuleVersion(existing, strategy.id);
    if (existing.some((rule) => rule.ruleVersion === version)) {
      toast(`A versão ${version} já existe para esta estratégia.`, { type: 'warn' });
      return;
    }
    setSavingRule(true);
    try {
      const now = new Date().toISOString();
      await finance.ds.strategyRules.put({
        id: `rule-${strategy.id}-${version}-${Date.now().toString(36)}`,
        strategyId: strategy.id,
        ruleVersion: version,
        label: parsed.label || `Regra ${version}`,
        status: 'draft',
        source: ruleSource,
        aiNotes: parsed.aiNotes,
        spec: parsed.spec,
        createdAt: now,
        updatedAt: now,
        deviceId: finance.ds.deviceId,
        version: 0,
      });
      await load();
      setRuleEditorFor(null);
      setRuleJson('');
      toast(`Versão ${version} salva como rascunho. Revise e aprove antes de usar em backtest ou robô.`, { type: 'ok' });
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Falha ao salvar regra.', { type: 'error' });
    } finally {
      setSavingRule(false);
    }
  };

  const setRuleStatus = async (rule, status) => {
    if (!finance?.ds) return;
    try {
      const now = new Date().toISOString();
      await finance.ds.strategyRules.put({
        ...rule,
        status,
        approvedAt: status === 'validated' ? now : rule.approvedAt,
        updatedAt: now,
      });
      await load();
      toast(status === 'validated' ? `Versão ${rule.ruleVersion} aprovada para a próxima etapa de backtest/paper.` : `Versão ${rule.ruleVersion}: ${RULE_STATUS_LABEL[status]}.`, { type: 'ok' });
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Falha ao atualizar regra.', { type: 'error' });
    }
  };

  const exportDossier = (strategy) => {
    const packet = createStrategyAgentPacket({
      strategy,
      ruleVersions: data.ruleVersions,
      examples: data.examples,
      trades: data.trades,
      robots: data.robots,
    });
    const blob = new Blob([JSON.stringify(packet, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `giantrades-strategy-${safeStem(strategy.name)}-agent.json`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('Pacote de agente da estratégia exportado (regras, exemplos, trades e métricas).', { type: 'ok' });
  };

  return (
    <div className="cmd-page sg-page">
      <div className="cmd-page-head">
        <div>
          <h1 className="cmd-page-title">Estratégias</h1>
          <p className="sg-subtitle">Cards por estratégia, métricas dos trades vinculados, dados do catálogo e retorno da IA.</p>
        </div>
        <div className="cmd-actions">
          <button type="button" className="cmd-refresh" onClick={() => { resetForm(); setShowForm((value) => !value); }}>
            {showForm ? <X size={15} aria-hidden="true" /> : <Plus size={15} aria-hidden="true" />} {showForm ? 'Fechar formulário' : 'Nova estratégia'}
          </button>
        </div>
      </div>
      <ModuleTabs module="trading" />

      <section className="card sg-notice" aria-label="Como as métricas são calculadas">
        <strong>Métricas calculadas, não promessas de edge</strong>
        <p>
          Win rate, Avg R, Profit Factor, expectancy e PnL vêm dos trades vinculados usando as fórmulas únicas do app
          (amostra &lt; {MIN_SAMPLE} aparece sinalizada). Estatísticas do catálogo são apenas rótulos de pesquisa.
          Os dados “reportados pela IA” ficam separados e não alteram os cálculos.
        </p>
      </section>

      <div className="sg-stats" aria-label="Resumo">
        <div className="sg-stat"><span>Estratégias</span><strong>{totals.strategies}</strong></div>
        <div className="sg-stat"><span>Trades vinculados</span><strong>{totals.trades}</strong></div>
        <div className="sg-stat"><span>Exemplos vinculados</span><strong>{totals.examples}</strong></div>
        <div className="sg-stat"><span>Robôs vinculados</span><strong>{totals.robots}</strong></div>
      </div>

      {showForm && (
        <section className="card sg-form-card" aria-label="Formulário de estratégia">
          <div className="sg-section-head">
            <h2>{editing ? 'Editar estratégia' : 'Nova estratégia'}</h2>
            {editing && <button type="button" className="sg-btn" onClick={() => { resetForm(); setShowForm(false); }}>Cancelar edição</button>}
          </div>
          <form className="sg-form" onSubmit={saveStrategy}>
            <div className="sg-form-grid">
              <label className="sg-field">
                <span>Nome *</span>
                <input value={form.name} onChange={(event) => setForm((f) => ({ ...f, name: event.target.value }))} placeholder="Ex.: Rompimento abertura MGC" aria-label="Nome da estratégia" />
              </label>
              <label className="sg-field">
                <span>Status</span>
                <select value={form.status} onChange={(event) => setForm((f) => ({ ...f, status: event.target.value }))} aria-label="Status da estratégia">
                  {STATUS_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <label className="sg-field">
                <span>Timeframe</span>
                <input value={form.timeframe} onChange={(event) => setForm((f) => ({ ...f, timeframe: event.target.value }))} placeholder="5m, 15m, 1h…" aria-label="Timeframe da estratégia" />
              </label>
              <label className="sg-field">
                <span>Símbolos (vírgula)</span>
                <input value={form.symbols} onChange={(event) => setForm((f) => ({ ...f, symbols: event.target.value }))} placeholder="/MGCG27:XCEC, /MNQH27:XCME" aria-label="Símbolos da estratégia" />
              </label>
              <label className="sg-field sg-span-2">
                <span>Descrição</span>
                <textarea rows={2} value={form.description} onChange={(event) => setForm((f) => ({ ...f, description: event.target.value }))} aria-label="Descrição da estratégia" />
              </label>
              <label className="sg-field">
                <span>Tese / hipótese</span>
                <textarea rows={2} value={form.thesis} onChange={(event) => setForm((f) => ({ ...f, thesis: event.target.value }))} aria-label="Tese da estratégia" />
              </label>
              <label className="sg-field">
                <span>Regras determinísticas</span>
                <textarea rows={2} value={form.rules} onChange={(event) => setForm((f) => ({ ...f, rules: event.target.value }))} aria-label="Regras da estratégia" />
              </label>
              <label className="sg-field sg-span-2">
                <span>Tags (vírgula)</span>
                <input value={form.tags} onChange={(event) => setForm((f) => ({ ...f, tags: event.target.value }))} aria-label="Tags da estratégia" />
              </label>
              <label className="sg-field sg-span-2">
                <span>Revisão / resposta da IA</span>
                <textarea rows={3} value={form.aiReview} onChange={(event) => setForm((f) => ({ ...f, aiReview: event.target.value }))} placeholder="Cole aqui a análise da IA para acompanhar a estratégia e realimentar os próximos dossiês." aria-label="Revisão da IA para a estratégia" />
              </label>
            </div>

            <div className="sg-ai-box">
              <div className="sg-section-head">
                <h3>Métricas reportadas pela IA (opcional, não verificadas)</h3>
                <span>Separadas das métricas calculadas pelos trades.</span>
              </div>
              <div className="sg-form-grid">
                <label className="sg-field"><span>Amostra (n)</span><input inputMode="decimal" value={form.aiSampleSize} onChange={(event) => setForm((f) => ({ ...f, aiSampleSize: event.target.value }))} aria-label="Amostra reportada pela IA" /></label>
                <label className="sg-field"><span>Win rate (%)</span><input inputMode="decimal" value={form.aiWinRatePct} onChange={(event) => setForm((f) => ({ ...f, aiWinRatePct: event.target.value }))} aria-label="Win rate reportado pela IA" /></label>
                <label className="sg-field"><span>Avg R</span><input inputMode="decimal" value={form.aiAvgR} onChange={(event) => setForm((f) => ({ ...f, aiAvgR: event.target.value }))} aria-label="Avg R reportado pela IA" /></label>
                <label className="sg-field"><span>Profit factor</span><input inputMode="decimal" value={form.aiProfitFactor} onChange={(event) => setForm((f) => ({ ...f, aiProfitFactor: event.target.value }))} aria-label="Profit factor reportado pela IA" /></label>
                <label className="sg-field"><span>Expectancy</span><input inputMode="decimal" value={form.aiExpectancy} onChange={(event) => setForm((f) => ({ ...f, aiExpectancy: event.target.value }))} aria-label="Expectancy reportada pela IA" /></label>
                <label className="sg-field"><span>Notas da IA</span><input value={form.aiNotes} onChange={(event) => setForm((f) => ({ ...f, aiNotes: event.target.value }))} aria-label="Notas das métricas da IA" /></label>
              </div>
            </div>

            <div className="sg-form-actions">
              <button type="submit" className="btn" disabled={saving}><Save size={16} aria-hidden="true" /> {saving ? 'Salvando…' : 'Salvar estratégia'}</button>
            </div>
          </form>
        </section>
      )}

      {loading ? (
        <div className="sg-empty" role="status">Carregando estratégias…</div>
      ) : cards.length === 0 ? (
        <div className="sg-empty">Nenhuma estratégia criada. Use “Nova estratégia” para cadastrar a primeira e depois vincule exemplos no Research Lab e trades na aba Trades.</div>
      ) : (
        <div className="sg-grid">
          {cards.map(({ strategy, metrics, catalog, robots, robotCapital, robotPnl, rules, currentRule }) => {
            const aiRows = aiMetricRows(strategy.aiReportedMetrics);
            const hasAi = aiRows.length > 0 || strategy.aiReportedMetrics?.notes || strategy.aiReview;
            return (
              <article className="card sg-card" key={strategy.id}>
                <div className="sg-card-head">
                  <div>
                    <span className={`sg-status sg-status-${strategy.status}`}>{STATUS_LABEL[strategy.status] || strategy.status}</span>
                    <h3>{strategy.name}</h3>
                    {strategy.timeframe && <span className="sg-meta-line">Timeframe: {strategy.timeframe}</span>}
                    {strategy.symbols?.length > 0 && <span className="sg-meta-line">Símbolos: {strategy.symbols.join(', ')}</span>}
                  </div>
                  <div className="sg-card-actions">
                    <button type="button" className="sg-icon-btn" onClick={() => startEdit(strategy)} aria-label={`Editar estratégia ${strategy.name}`} title="Editar"><Pencil size={15} aria-hidden="true" /></button>
                    {deleteCandidate === strategy.id ? (
                      <>
                        <button type="button" className="sg-text-btn sg-danger" onClick={() => removeStrategy(strategy)}>Confirmar</button>
                        <button type="button" className="sg-text-btn" onClick={() => setDeleteCandidate(null)}>Cancelar</button>
                      </>
                    ) : (
                      <button type="button" className="sg-icon-btn sg-danger" onClick={() => setDeleteCandidate(strategy.id)} aria-label={`Excluir estratégia ${strategy.name}`} title="Excluir"><Trash2 size={15} aria-hidden="true" /></button>
                    )}
                  </div>
                </div>

                {strategy.description && <p className="sg-description">{strategy.description}</p>}
                {strategy.tags?.length > 0 && (
                  <div className="sg-tags">{strategy.tags.map((tag) => <span key={tag} className="sg-tag">{tag}</span>)}</div>
                )}

                <div className="sg-metrics-block">
                  <div className="sg-metrics-title">
                    <strong>Métricas dos trades vinculados</strong>
                    {metrics.n > 0 && metrics.n < MIN_SAMPLE && <span className="sg-warn-badge">amostra insuficiente (n&lt;{MIN_SAMPLE})</span>}
                    {metrics.n === 0 && <span className="sg-muted-badge">sem trades vinculados</span>}
                  </div>
                  <div className="sg-metrics-grid">
                    <div className="sg-metric"><span>Trades</span><strong>{metrics.n}</strong></div>
                    <div className="sg-metric"><span>Winrate</span><strong>{metrics.n ? pct(metrics.winRate) : '—'}</strong></div>
                    <div className="sg-metric"><span>Avg R</span><strong>{metrics.n ? rLabel(metrics.avgR) : '—'}</strong></div>
                    <div className="sg-metric"><span>PF</span><strong>{metrics.n ? pfLabel(metrics.profitFactor) : '—'}</strong></div>
                    <div className="sg-metric"><span>Expectancy</span><strong>{metrics.n ? fmtMoney(metrics.expectancy) : '—'}</strong></div>
                    <div className="sg-metric"><span>PnL</span><strong className={metrics.weightedPnL >= 0 ? 'sg-pos' : 'sg-neg'}>{fmtMoney(metrics.weightedPnL)}</strong></div>
                  </div>
                  {metrics.n > 0 && (
                    <div className="sg-directions">Long: {metrics.long.n} · {pct(metrics.long.winRate)} · {rLabel(metrics.long.avgR)} &nbsp;|&nbsp; Short: {metrics.short.n} · {pct(metrics.short.winRate)} · {rLabel(metrics.short.avgR)}</div>
                  )}
                </div>

                <div className="sg-metrics-block">
                  <div className="sg-metrics-title"><strong>Catálogo de pesquisa vinculado</strong></div>
                  <div className="sg-catalog-row">
                    <span>{catalog.total} exemplos</span>
                    <span>Vencedoras {catalog.winners}</span>
                    <span>Perdedoras {catalog.losers}</span>
                    <span>Breakeven {catalog.breakeven}</span>
                    <span>Oportunidades {catalog.opportunities}</span>
                    <span>Rejeitadas {catalog.rejected}</span>
                    <span>Não revisadas {catalog.unreviewed}</span>
                    <span>WR catálogo: {catalog.winRate == null ? '—' : pct(catalog.winRate)}</span>
                  </div>
                </div>

                <div className="sg-metrics-block">
                  <div className="sg-metrics-title">
                    <strong>Regra versionada</strong>
                    {currentRule
                      ? <span className="sg-rule-current">vigente: {currentRule.ruleVersion} · {RULE_STATUS_LABEL[currentRule.status] || currentRule.status}</span>
                      : <span className="sg-muted-badge">sem regra</span>}
                  </div>
                  {rules.length === 0 ? (
                    <span className="sg-meta-line">Importe um JSON da IA no formato giantrades.strategy-rule.v1 ou use o template para começar.</span>
                  ) : (
                    <div className="sg-rule-list">
                      {rules.map((rule) => (
                        <div key={rule.id} className={`sg-rule-item ${currentRule?.id === rule.id ? 'is-current' : ''}`}>
                          <div className="sg-rule-item-main">
                            <strong>{rule.ruleVersion}</strong>
                            <span>{rule.label || 'Regra'} · {RULE_STATUS_LABEL[rule.status] || rule.status} · {rule.spec?.entry?.conditions?.length || 0} condição(ões) · {rule.spec?.targets?.length || 0} alvo(s){rule.approvedAt ? ` · aprovada ${new Date(rule.approvedAt).toLocaleDateString('pt-BR')}` : ''}</span>
                          </div>
                          <div className="sg-rule-item-actions">
                            {rule.status === 'draft' && <button type="button" className="sg-text-btn" onClick={() => setRuleStatus(rule, 'testing')}>Em teste</button>}
                            {rule.status !== 'validated' && rule.status !== 'archived' && <button type="button" className="sg-text-btn" onClick={() => setRuleStatus(rule, 'validated')}>Aprovar</button>}
                            {rule.status === 'validated' && <button type="button" className="sg-text-btn" onClick={() => setRuleStatus(rule, 'archived')}>Arquivar</button>}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                  {currentRule?.spec?.entry?.conditions?.length > 0 && (
                    <ul className="sg-rule-conditions">
                      {currentRule.spec.entry.conditions.slice(0, 3).map((condition, index) => <li key={index}>{condition}</li>)}
                    </ul>
                  )}
                  <div className="sg-rule-actions">
                    <button type="button" className="sg-btn" onClick={() => openRuleEditor(strategy)}>
                      {ruleEditorFor === strategy.id ? 'Fechar importador' : 'Importar regra IA'}
                    </button>
                  </div>
                  {ruleEditorFor === strategy.id && (
                    <div className="sg-rule-editor">
                      <div className="sg-form-grid">
                        <label className="sg-field">
                          <span>Versão da regra</span>
                          <input value={ruleVersionLabel} onChange={(event) => setRuleVersionLabel(event.target.value)} aria-label="Versão da regra" />
                        </label>
                        <label className="sg-field">
                          <span>Origem</span>
                          <select value={ruleSource} onChange={(event) => setRuleSource(event.target.value)} aria-label="Origem da regra">
                            <option value="ai_import">JSON da IA</option>
                            <option value="manual">Manual</option>
                          </select>
                        </label>
                      </div>
                      <label className="sg-field">
                        <span>JSON da regra (giantrades.strategy-rule.v1)</span>
                        <textarea rows={10} value={ruleJson} onChange={(event) => setRuleJson(event.target.value)} aria-label="JSON da regra versionada" />
                      </label>
                      <p className="sg-rule-hint">A importação cria um rascunho imutável. Aprovar não executa ordens: apenas libera a versão para a próxima etapa (features/backtest/paper).</p>
                      <div className="sg-form-actions">
                        <button type="button" className="btn" onClick={() => saveRuleImport(strategy)} disabled={savingRule}>{savingRule ? 'Salvando…' : 'Salvar rascunho de regra'}</button>
                        <button
                          type="button"
                          className="sg-btn"
                          onClick={() => setRuleJson(JSON.stringify({ ...createStrategyRuleTemplate(strategy), version: ruleVersionLabel || 'v1' }, null, 2))}
                        >
                          Restaurar template
                        </button>
                        <label className="sg-btn sg-file-btn">
                          Carregar arquivo JSON
                          <input
                            className="sg-file-input"
                            type="file"
                            accept=".json,application/json,text/plain"
                            aria-label="Carregar arquivo JSON da regra"
                            onChange={async (event) => {
                              const input = event.target;
                              const file = input.files?.[0];
                              if (!file) return;
                              try {
                                const text = await file.text();
                                setRuleJson(text);
                                toast('Arquivo carregado. Revise o JSON e salve como rascunho.', { type: 'ok' });
                              } catch (error) {
                                toast(error instanceof Error ? error.message : 'Falha ao ler o arquivo.', { type: 'error' });
                              } finally {
                                input.value = '';
                              }
                            }}
                          />
                        </label>
                      </div>
                    </div>
                  )}
                </div>

                <div className="sg-metrics-block">
                  <div className="sg-metrics-title"><strong>Robôs nesta estratégia</strong></div>
                  {robots.length === 0 ? (
                    <span className="sg-meta-line">Nenhum robô vinculado.</span>
                  ) : (
                    <>
                      <div className="sg-catalog-row">
                        <span>{robots.length} robô(s)</span>
                        <span>Capital {fmtMoney(robotCapital)}</span>
                        <span className={robotPnl >= 0 ? 'sg-pos' : 'sg-neg'}>PnL {fmtMoney(robotPnl)}</span>
                      </div>
                      <div className="sg-robot-mini-list">
                        {robots.map(({ robot, perf }) => (
                          <span key={robot.id} className="sg-robot-mini">{robot.name}: {fmtMoney(perf.realizedPnL)} ({pct(perf.returnPct)})</span>
                        ))}
                      </div>
                    </>
                  )}
                </div>

                {hasAi && (
                  <div className="sg-metrics-block sg-ai-block">
                    <div className="sg-metrics-title"><strong>Dados reportados pela IA</strong><span className="sg-warn-badge">não verificado</span></div>
                    {aiRows.length > 0 && (
                      <div className="sg-metrics-grid">
                        {aiRows.map(([label, value]) => (
                          <div className="sg-metric" key={label}><span>{label}</span><strong>{value}</strong></div>
                        ))}
                      </div>
                    )}
                    {strategy.aiReportedMetrics?.notes && <p className="sg-ai-note">{strategy.aiReportedMetrics.notes}</p>}
                    {strategy.aiReview && <p className="sg-ai-review">{strategy.aiReview}</p>}
                  </div>
                )}

                <div className="sg-card-footer">
                  <button type="button" className="sg-btn" onClick={() => navigate(`/strategy-research?strategy=${encodeURIComponent(strategy.id)}`)}>Coletar exemplos</button>
                  <button type="button" className="sg-btn" onClick={() => navigate('/backtest-review')}>Revisar backtest</button>
                  <button type="button" className="sg-btn" onClick={() => navigate('/automation')}>Automation</button>
                  <button type="button" className="sg-btn" onClick={() => exportDossier(strategy)}>Pacote Agente IA</button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
