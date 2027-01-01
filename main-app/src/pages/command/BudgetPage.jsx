// Módulo Gastos — aba Orçamento e Projeção. Destaca recorrências mensais (ganhos e
// gastos fixos, geradas automaticamente todo mês), metas por categoria, sugestões,
// meta de poupança e projeção de caixa. Compõe selectors do motor — sem fórmula nova.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { NavLink } from 'react-router-dom';
import ModuleTabsWithPeriod from '../../ModuleTabsWithPeriod';
import useEngineData from '../../useEngineData';
import { usePeriod } from '@apps/state';
import { useToast } from '@apps/ui/Toast';
import { DashSkeleton, ActionableError } from '@apps/ui/DataState';
import { fmtMoney } from '@apps/ui/currency';
import { CATEGORY_ICONS, CATEGORY_COLORS } from '@apps/ui/categoryIcons';
import {
  Tag, Gift, Wallet, PiggyBank, Sparkles, TrendingUp, Repeat, Pencil, Trash2,
} from 'lucide-react';
import {
  listCategories, getBudgets, saveBudget, budgetStatus, rolloverAmount, getRolloverCats,
  setRolloverCats, suggestBudget, currentYm, getSavingsGoal, saveSavingsGoal, savingsProgress,
  recurringTemplates, recurringDue, categoryOf,
} from '@apps/lib/db';

const ICONS = CATEGORY_ICONS;
const COLORS = CATEGORY_COLORS;
const ALERT_PCT = 80;
const EMPTY_REC_FORM = {
  type: 'expense', note: '', amount: '', category: 'moradia', accountId: '', day: '5', every: '1',
};

function CatIcon({ name, color, size = 16 }) {
  const Cmp = ICONS[name] || Tag;
  return <span className="bp-ico" style={{ color: COLORS[color] || COLORS.gray, borderColor: COLORS[color] || COLORS.gray }}><Cmp size={size} strokeWidth={2} /></span>;
}

export default function BudgetPage() {
  const { period, setPeriod } = usePeriod();
  const { toast } = useToast();
  const ym = period.mode === 'month' ? (period.ym ?? currentYm()) : currentYm();
  const { loading, data, error, reload, finance } = useEngineData(async (f) => {
    const [txs, categories, budgets, rolloverCats, savingsGoal, forecast, safeAvailable, accounts] = await Promise.all([
      f.ds.transactions.list(), listCategories(f.ds), getBudgets(f.ds), getRolloverCats(f.ds),
      getSavingsGoal(f.ds), f.wealth.forecast(), f.wealth.safeAvailable(), f.ds.accounts.list(),
    ]);
    return { txs, categories, budgets, rolloverCats, savingsGoal, forecast, safeAvailable, accounts };
  });

  const [editor, setEditor] = useState({ catId: '', amount: '' });
  const [busy, setBusy] = useState(false);
  const [goalInput, setGoalInput] = useState('');
  const [recForm, setRecForm] = useState(EMPTY_REC_FORM);
  const [recEditingId, setRecEditingId] = useState(null);
  const [recBusy, setRecBusy] = useState(false);
  const autoGenBusy = useRef(false);

  const personalAccounts = useMemo(
    () => (data?.accounts ?? [])
      .filter((a) => a.kind !== 'prop' && !a.disabled && !a.hidden)
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')),
    [data],
  );

  useEffect(() => {
    if (!recForm.accountId && personalAccounts[0]) {
      setRecForm((s) => ({ ...s, accountId: personalAccounts[0].id }));
    }
  }, [personalAccounts, recForm.accountId]);

  // Recorrências: gera automaticamente as parcelas em atraso/do mês selecionado (<= mês atual).
  useEffect(() => {
    if (!data || !finance || autoGenBusy.current) return;
    if (ym > currentYm()) return;
    const due = recurringDue(data.txs, ym);
    if (due.length === 0) return;
    autoGenBusy.current = true;
    (async () => {
      try {
        await finance.money.generateDueRecurring(ym);
      } catch {
        /* tenta no próximo carregamento */
      } finally {
        autoGenBusy.current = false;
      }
    })();
  }, [data, finance, ym]);

  const view = useMemo(() => {
    if (!data) return null;
    const cats = data.categories ?? [];
    const catById = new Map(cats.map((c) => [c.id, c]));
    const monthBudgets = data.budgets[ym] ?? {};
    const rows = budgetStatus(data.txs, monthBudgets, ym, cats);
    const rollovers = rolloverAmount(data.txs, data.budgets, data.rolloverCats, ym, cats);
    const rolloverByCat = new Map(rollovers.map((r) => [r.categoryId, r]));
    const totalBudget = rows.reduce((s, r) => s + (r.budget || 0), 0);
    const totalSpent = rows.reduce((s, r) => s + (r.spent || 0), 0);
    const remaining = Number((totalBudget - totalSpent).toFixed(2));
    const now = new Date();
    const isCurrent = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}` === ym;
    const lastDay = new Date(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0).getDate();
    const daysLeft = isCurrent ? Math.max(1, lastDay - now.getDate() + 1) : lastDay;
    const perDay = remaining > 0 ? Number((remaining / daysLeft).toFixed(2)) : 0;
    const suggestions = suggestBudget(data.txs, ym, 3, cats)
      .filter((s) => !(monthBudgets[s.categoryId] > 0))
      .slice(0, 8);
    const recurring = recurringTemplates(data.txs)
      .map((t) => ({
        tx: t,
        isExpense: t.kind === 'expense',
        cat: catById.get(categoryOf(t, cats) ?? 'outros') ?? null,
      }))
      .sort((a, b) => {
        if (a.isExpense !== b.isExpense) return a.isExpense ? -1 : 1;
        return (a.tx.recurrence?.day ?? 1) - (b.tx.recurrence?.day ?? 1);
      });
    const recurringExpense = recurring.filter((r) => r.isExpense).reduce((s, r) => s + Math.abs(r.tx.amount || 0), 0);
    const recurringIncome = recurring.filter((r) => !r.isExpense).reduce((s, r) => s + Math.abs(r.tx.amount || 0), 0);
    const dueForMonth = recurringDue(data.txs, ym);
    return {
      cats, catById, rows, rolloverByCat, totalBudget, totalSpent, remaining, perDay, daysLeft,
      suggestions, savings: savingsProgress(data.txs, data.savingsGoal ?? {}, ym),
      recurring, recurringExpense, recurringIncome, dueForMonth,
    };
  }, [data, ym]);

  const doSave = useCallback(async (catId, amount) => {
    const f = finance;
    if (!f || !catId) return;
    await saveBudget(f.ds, ym, catId, Number(amount) || 0);
    const cats = data?.categories ?? [];
    const spent = (data?.txs ?? []).filter((t) => t.kind === 'expense' && t.date.slice(0, 7) === ym);
    const rows = budgetStatus(spent, { [catId]: Number(amount) || 0 }, ym, cats);
    const r = rows.find((x) => x.categoryId === catId);
    if (r && r.budget > 0 && r.pct >= ALERT_PCT) {
      toast(`${catId} em ${Math.round(r.pct)}% da meta (${fmtMoney(r.spent, 'USD')} / ${fmtMoney(r.budget, 'USD')})`, { type: 'warn' });
    }
  }, [finance, ym, data, toast]);

  const doSaveGoal = useCallback(async (amount) => {
    const f = finance;
    if (!f) return;
    await saveSavingsGoal(f.ds, ym, Number(amount) || 0);
  }, [finance, ym]);

  const applySuggestions = useCallback(async () => {
    const f = finance;
    if (!f || !view) return;
    setBusy(true);
    try {
      for (const s of view.suggestions) await saveBudget(f.ds, ym, s.categoryId, s.average);
      toast(`${view.suggestions.length} meta(s) sugerida(s) aplicada(s).`);
    } finally {
      setBusy(false);
    }
  }, [finance, view, ym, toast]);

  const toggleRollover = useCallback(async (catId) => {
    const f = finance;
    if (!f || !data) return;
    const cur = data.rolloverCats ?? [];
    await setRolloverCats(f.ds, cur.includes(catId) ? cur.filter((c) => c !== catId) : [...cur, catId]);
  }, [finance, data]);

  const resetRecForm = () => {
    setRecEditingId(null);
    setRecForm({ ...EMPTY_REC_FORM, accountId: recForm.accountId });
  };

  const startEditRecurring = (item) => {
    const t = item.tx;
    setRecEditingId(t.id);
    setRecForm({
      type: item.isExpense ? 'expense' : 'income',
      note: t.note ?? '',
      amount: String(Math.abs(t.amount || 0)),
      category: t.category ?? 'moradia',
      accountId: t.accountId ?? personalAccounts[0]?.id ?? '',
      day: String(t.recurrence?.day ?? 1),
      every: String(t.recurrence?.everyMonths ?? 1),
    });
  };

  const saveRecurring = useCallback(async () => {
    const f = finance;
    if (!f) return;
    const amount = Number(String(recForm.amount).replace(',', '.'));
    if (!(amount > 0)) { toast('Informe um valor maior que zero.', { type: 'warn' }); return; }
    if (!recForm.accountId) { toast('Escolha uma conta.', { type: 'warn' }); return; }
    const day = Math.min(31, Math.max(1, Number(recForm.day) || 1));
    const every = Math.max(1, Number(recForm.every) || 1);
    const recurrence = { freq: 'monthly', day, everyMonths: every };
    const note = recForm.note.trim() || undefined;
    const isExpense = recForm.type === 'expense';
    setRecBusy(true);
    try {
      if (recEditingId) {
        await f.money.updateTransaction(recEditingId, {
          kind: isExpense ? 'expense' : 'income',
          amount: isExpense ? -Math.abs(amount) : Math.abs(amount),
          category: isExpense ? recForm.category : undefined,
          note,
          accountId: recForm.accountId,
          recurrence,
        });
        toast('Recorrência atualizada.');
      } else {
        const [yy, mm] = ym.split('-').map(Number);
        const lastDay = new Date(yy, mm, 0).getDate();
        const anchorDay = Math.min(day, lastDay);
        const anchorDate = `${ym}-${String(anchorDay).padStart(2, '0')}T12:00:00.000Z`;
        if (isExpense) {
          await f.money.recordExpense({
            accountId: recForm.accountId, amount, currency: 'USD', category: recForm.category,
            date: anchorDate, note, recurrence, paid: true,
          });
        } else {
          await f.money.recordIncome({
            accountId: recForm.accountId, amount, currency: 'USD',
            date: anchorDate, note, recurrence, paid: true,
          });
        }
        toast(isExpense ? 'Gasto recorrente criado — será lançado todo mês.' : 'Ganho recorrente criado — será lançado todo mês.');
      }
      resetRecForm();
    } catch (e) {
      toast(`Falha ao salvar recorrência: ${e instanceof Error ? e.message : e}`, { type: 'error' });
    } finally {
      setRecBusy(false);
    }
  }, [finance, recForm, recEditingId, ym, toast]);

  const removeRecurring = useCallback(async (templateId) => {
    const f = finance;
    if (!f) return;
    await f.money.removeTransaction(templateId);
    if (recEditingId === templateId) resetRecForm();
    toast('Recorrência removida (lançamentos já gerados permanecem).');
  }, [finance, recEditingId, toast]);

  const generateDueNow = useCallback(async () => {
    const f = finance;
    if (!f) return;
    setRecBusy(true);
    try {
      const made = await f.money.generateDueRecurring(ym);
      toast(`${made.length} lançamento(s) recorrente(s) gerado(s) em ${ym}.`);
    } finally {
      setRecBusy(false);
    }
  }, [finance, ym, toast]);

  return (
    <div className="cmd-page">
      <div className="cmd-page-head">
        <h1 className="cmd-page-title">Orçamento e Projeção</h1>
      </div>
      <ModuleTabsWithPeriod module="gastos" period={period} onChange={setPeriod} />

      {error && view && <ActionableError stale error={error} onRetry={reload} label="o Orçamento" />}
      {error && !view ? (
        <ActionableError error={error} onRetry={reload} label="o Orçamento" />
      ) : loading || !view ? (
        <DashSkeleton cards={3} widgets={2} />
      ) : (
        <>
          <div className="bp-cards">
            <div className="bp-card">
              <span className="bp-label">Orçamento do mês</span>
              <span className="bp-value">{fmtMoney(view.totalBudget, 'USD')}</span>
              <span className="bp-sub">{view.rows.length} categoria(s) com meta</span>
            </div>
            <div className="bp-card bp-card-out">
              <span className="bp-label">Gasto</span>
              <span className="bp-value bp-neg">{fmtMoney(view.totalSpent, 'USD')}</span>
              <span className="bp-sub">{view.totalBudget > 0 ? `${Math.round((view.totalSpent / view.totalBudget) * 100)}% da meta` : 'sem metas'}</span>
            </div>
            <div className="bp-card">
              <span className="bp-label">Ainda posso gastar</span>
              <span className={`bp-value ${view.remaining >= 0 ? 'bp-pos' : 'bp-neg'}`}>{fmtMoney(view.remaining, 'USD')}</span>
              <span className="bp-sub">{view.daysLeft} dia(s) restante(s) · {view.perDay > 0 ? `${fmtMoney(view.perDay, 'USD')}/dia` : 'sem folga'}</span>
            </div>
          </div>

          {/* Recorrências mensais (ganhos + gastos fixos) */}
          <div className="dash-section bp-rec-section">
            <div className="dash-title">
              <span><Repeat size={14} /> Recorrentes mensais</span>
              <span className="bp-sub">entram todo mês automaticamente</span>
            </div>
            <p className="bp-hint">
              Cadastre salário, aluguel, assinaturas e outros ganhos/gastos fixos. Eles são lançados
              sozinhos todo mês no dia escolhido (a partir do mês em que foram criados).
            </p>

            {(view.recurring.length > 0 || view.recurringIncome > 0 || view.recurringExpense > 0) && (
              <div className="bp-rec-summary">
                <div className="bp-rec-stat">
                  <span>Ganhos fixos / mês</span>
                  <strong className="bp-pos">{fmtMoney(view.recurringIncome, 'USD')}</strong>
                </div>
                <div className="bp-rec-stat">
                  <span>Gastos fixos / mês</span>
                  <strong className="bp-neg">{fmtMoney(view.recurringExpense, 'USD')}</strong>
                </div>
                <div className="bp-rec-stat">
                  <span>Sobra fixa</span>
                  <strong className={view.recurringIncome - view.recurringExpense >= 0 ? 'bp-pos' : 'bp-neg'}>
                    {fmtMoney(view.recurringIncome - view.recurringExpense, 'USD')}
                  </strong>
                </div>
              </div>
            )}

            {view.recurring.length === 0 ? (
              <div className="bp-empty">Nenhuma recorrência cadastrada ainda. Adicione abaixo.</div>
            ) : (
              <div className="bp-rec-list">
                {view.recurring.map(({ tx, isExpense, cat }) => {
                  const everyMonths = tx.recurrence?.everyMonths ?? 1;
                  const accountName = personalAccounts.find((a) => a.id === tx.accountId)?.name ?? '';
                  return (
                    <div key={tx.id} className={`bp-rec-row${recEditingId === tx.id ? ' editing' : ''}`}>
                      <CatIcon name={isExpense ? (cat?.icon ?? 'Tag') : 'Gift'} color={isExpense ? (cat?.color ?? 'gray') : 'green'} size={16} />
                      <div className="bp-rec-main">
                        <span className="bp-rec-name">{tx.note || (isExpense ? (cat?.name ?? 'Gasto') : 'Ganho')}</span>
                        <span className="bp-rec-sub">
                          {isExpense ? (cat?.name ?? 'Gasto') : 'Ganho'}
                          {' · '}dia {tx.recurrence?.day ?? 1}
                          {everyMonths > 1 ? ` · a cada ${everyMonths} meses` : ' · todo mês'}
                          {accountName ? ` · ${accountName}` : ''}
                        </span>
                      </div>
                      <span className={`bp-rec-amt ${isExpense ? 'bp-neg' : 'bp-pos'}`}>
                        {isExpense ? '−' : '+'}{fmtMoney(Math.abs(tx.amount || 0), 'USD')}
                      </span>
                      <button type="button" className="bp-mini bp-rec-mini" onClick={() => startEditRecurring({ tx, isExpense, cat })} title="Editar recorrência" aria-label="Editar recorrência">
                        <Pencil size={13} />
                      </button>
                      <button type="button" className="bp-mini bp-rec-mini bp-rec-del" onClick={() => removeRecurring(tx.id)} title="Excluir recorrência" aria-label="Excluir recorrência">
                        <Trash2 size={13} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="bp-rec-form">
              <div className="bp-rec-type" role="group" aria-label="Tipo de recorrência">
                <button type="button" className={`bp-rec-type-btn${recForm.type === 'expense' ? ' active exp' : ''}`} aria-pressed={recForm.type === 'expense'} onClick={() => setRecForm((s) => ({ ...s, type: 'expense' }))}>
                  Gasto fixo
                </button>
                <button type="button" className={`bp-rec-type-btn${recForm.type === 'income' ? ' active inc' : ''}`} aria-pressed={recForm.type === 'income'} onClick={() => setRecForm((s) => ({ ...s, type: 'income' }))}>
                  Ganho fixo
                </button>
              </div>
              <div className="bp-rec-fields">
                <label className="bp-field bp-field-grow">
                  <span>Descrição</span>
                  <input className="bp-input" type="text" value={recForm.note} onChange={(e) => setRecForm((s) => ({ ...s, note: e.target.value }))} placeholder={recForm.type === 'expense' ? 'Ex.: Aluguel, Netflix' : 'Ex.: Salário, Freelance'} aria-label="Descrição da recorrência" />
                </label>
                <label className="bp-field">
                  <span>Valor (USD)</span>
                  <input className="bp-input" type="number" min="0" step="0.01" value={recForm.amount} onChange={(e) => setRecForm((s) => ({ ...s, amount: e.target.value }))} placeholder="0,00" aria-label="Valor da recorrência" />
                </label>
                {recForm.type === 'expense' && (
                  <label className="bp-field">
                    <span>Categoria</span>
                    <select className="bp-input" value={recForm.category} onChange={(e) => setRecForm((s) => ({ ...s, category: e.target.value }))} aria-label="Categoria da recorrência">
                      {view.cats.filter((c) => !c.parent).map((c) => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                  </label>
                )}
                <label className="bp-field">
                  <span>Conta</span>
                  <select className="bp-input" value={recForm.accountId} onChange={(e) => setRecForm((s) => ({ ...s, accountId: e.target.value }))} aria-label="Conta da recorrência">
                    {personalAccounts.length === 0 && <option value="">Sem conta</option>}
                    {personalAccounts.map((a) => (<option key={a.id} value={a.id}>{a.name}</option>))}
                  </select>
                </label>
                <label className="bp-field bp-field-day">
                  <span>Dia</span>
                  <input className="bp-input" type="number" min="1" max="31" value={recForm.day} onChange={(e) => setRecForm((s) => ({ ...s, day: e.target.value }))} aria-label="Dia do mês da recorrência" />
                </label>
                <label className="bp-field">
                  <span>Frequência</span>
                  <select className="bp-input" value={recForm.every} onChange={(e) => setRecForm((s) => ({ ...s, every: e.target.value }))} aria-label="Frequência da recorrência">
                    <option value="1">Todo mês</option>
                    <option value="2">A cada 2 meses</option>
                    <option value="3">Trimestral</option>
                    <option value="6">Semestral</option>
                    <option value="12">Anual</option>
                  </select>
                </label>
              </div>
              <div className="bp-rec-form-actions">
                <button type="button" className="bp-btn" disabled={recBusy || !recForm.accountId} onClick={saveRecurring}>
                  {recEditingId ? 'Salvar alterações' : 'Adicionar recorrência'}
                </button>
                {recEditingId && (
                  <button type="button" className="bp-btn-ghost" onClick={resetRecForm}>Cancelar edição</button>
                )}
              </div>
            </div>

            {view.dueForMonth.length > 0 && (
              <div className="bp-due-row">
                <span>{view.dueForMonth.length} recorrência(s) pendente(s) de gerar em {ym}</span>
                <button type="button" className="bp-btn-ghost" disabled={recBusy} onClick={generateDueNow}>Gerar agora</button>
              </div>
            )}
          </div>

          {/* Metas por categoria */}
          <div className="dash-section">
            <div className="dash-title"><span><PiggyBank size={14} /> Metas por categoria</span><span className="bp-sub">{ym}</span></div>
            {view.rows.length === 0 && <div className="bp-empty">Sem metas. Defina abaixo ou aplique as sugestões.</div>}
            {view.rows.map((b) => {
              const cat = view.catById.get(b.categoryId) ?? { name: b.categoryId, icon: 'Tag', color: 'gray' };
              const ro = view.rolloverByCat.get(b.categoryId);
              const opted = (data?.rolloverCats ?? []).includes(b.categoryId);
              return (
                <div key={b.categoryId} className={`bp-budget${b.over ? ' over' : ''}`}>
                  <CatIcon name={cat.icon} color={cat.color} />
                  <div className="bp-budget-main">
                    <div className="bp-budget-top"><span>{cat.name}</span><span>{fmtMoney(b.spent, 'USD')} / {fmtMoney(b.budget, 'USD')}</span></div>
                    <div className="bp-bar-wrap"><span className="bp-bar" style={{ width: `${Math.min(100, b.pct)}%` }} /></div>
                    {opted && ro && ro.rollover > 0 && <div className="bp-sub">+{fmtMoney(ro.rollover, 'USD')} de rollover → efetivo {fmtMoney(ro.effective, 'USD')}</div>}
                  </div>
                  <span className="bp-pct">{Math.round(b.pct)}%{b.over ? ' ⚠️' : ''}</span>
                  <button type="button" className={`bp-mini${opted ? ' on' : ''}`} onClick={() => toggleRollover(b.categoryId)} title={opted ? 'Desativar rollover' : 'Ativar rollover'} aria-pressed={opted}>↻</button>
                </div>
              );
            })}

            <div className="bp-editor">
              <select className="bp-input" value={editor.catId} onChange={(e) => setEditor((s) => ({ ...s, catId: e.target.value }))} aria-label="Categoria da meta">
                <option value="">Categoria…</option>
                {view.cats.map((c) => (<option key={c.id} value={c.id}>{c.name}</option>))}
              </select>
              <input className="bp-input" type="number" min="0" step="0.01" value={editor.amount} onChange={(e) => setEditor((s) => ({ ...s, amount: e.target.value }))} placeholder="Meta" aria-label="Valor da meta" />
              <button type="button" className="bp-btn" disabled={!editor.catId || !(Number(editor.amount) >= 0)} onClick={() => { doSave(editor.catId, editor.amount); setEditor({ catId: '', amount: '' }); }}>Salvar meta</button>
            </div>
          </div>

          {/* Sugestões */}
          <div className="dash-section">
            <div className="dash-title"><span><Sparkles size={14} /> Sugestões (média 3 meses)</span></div>
            {view.suggestions.length === 0 ? (
              <div className="bp-empty">Sem sugestões — todas as categorias com gasto já têm meta.</div>
            ) : (
              <>
                {view.suggestions.map((s) => (
                  <div key={s.categoryId} className="bp-row">
                    <CatIcon name={(view.catById.get(s.categoryId) ?? {}).icon} color={(view.catById.get(s.categoryId) ?? {}).color} />
                    <span className="bp-row-name">{view.catById.get(s.categoryId)?.name ?? s.categoryId}</span>
                    <span className="bp-row-val">{fmtMoney(s.average, 'USD')}</span>
                    <button type="button" className="bp-mini" onClick={() => doSave(s.categoryId, s.average)} title={`Usar ${fmtMoney(s.average, 'USD')}`}>usar</button>
                  </div>
                ))}
                <div className="bp-actions">
                  <button type="button" className="bp-btn" disabled={busy} onClick={applySuggestions}>Aplicar todas as sugestões</button>
                </div>
              </>
            )}
          </div>

          {/* Meta de poupança do mês */}
          <div className="dash-section">
            <div className="dash-title"><span><PiggyBank size={14} /> Meta de poupança do mês</span></div>
            <div className="bp-editor">
              <input className="bp-input" type="number" min="0" step="0.01" value={goalInput} onChange={(e) => setGoalInput(e.target.value)} placeholder={view.savings.goal > 0 ? `Atual ${view.savings.goal}` : 'Ex.: 5000'} aria-label="Meta de poupança do mês" />
              <button type="button" className="bp-btn" onClick={() => { doSaveGoal(goalInput); setGoalInput(''); }}>Salvar meta</button>
            </div>
            {view.savings.goal > 0 && (
              <>
                <div className="bp-row"><span className="bp-row-name">Poupado no mês (entrou − gastou)</span><span className={`bp-row-val ${view.savings.saved >= 0 ? 'bp-pos' : 'bp-neg'}`}>{fmtMoney(view.savings.saved, 'USD')}</span></div>
                <div className="bp-bar-wrap"><span className="bp-bar" style={{ width: `${Math.max(0, Math.min(100, view.savings.pct ?? 0))}%` }} /></div>
                <div className="bp-sub">{view.savings.reached ? 'Meta batida 🎉' : `Falta ${fmtMoney(view.savings.remaining, 'USD')} · ${Math.round(view.savings.pct ?? 0)}%`}</div>
              </>
            )}
          </div>

          {/* Projeção de caixa */}
          {data?.forecast && (
            <div className="dash-section">
              <div className="dash-title"><span><TrendingUp size={14} /> Projeção de caixa</span><NavLink className="dash-link" to="/forecast">ajustar parâmetros →</NavLink></div>
              <div className="bp-row"><span className="bp-row-name">Caixa hoje</span><span className="bp-row-val">{fmtMoney(data.forecast.today, 'USD')}</span></div>
              <div className="bp-row"><span className="bp-row-name">Em 30 dias</span><span className="bp-row-val">{fmtMoney(data.forecast.d30, 'USD')}</span></div>
              <div className="bp-row"><span className="bp-row-name">Em 60 dias</span><span className="bp-row-val">{fmtMoney(data.forecast.d60, 'USD')}</span></div>
              <div className="bp-row"><span className="bp-row-name">Em 90 dias</span><span className="bp-row-val">{fmtMoney(data.forecast.d90, 'USD')}</span></div>
              <div className="bp-row"><span className="bp-row-name">Posso comprar (safe)</span><span className="bp-row-val">{fmtMoney(data.safeAvailable, 'USD')}</span></div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

const BP_CSS = `
.bp-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 10px; }
.bp-card { display: flex; flex-direction: column; gap: 2px; padding: 12px 14px; border-radius: 14px; border: 1px solid #1a2232; background: linear-gradient(180deg, #161b25 0%, #131825 100%); box-shadow: 0 6px 16px rgba(0,0,0,0.22); }
.bp-card-out .bp-value { color: var(--red, #e74c3c); }
.bp-label { font-size: 10px; text-transform: uppercase; letter-spacing: 0.4px; color: var(--muted, #a1a7b3); }
.bp-value { font-size: 1.28rem; font-weight: 800; font-variant-numeric: tabular-nums; }
.bp-sub { font-size: 11px; color: var(--muted, #a1a7b3); }
.bp-hint { margin: 0; font-size: 12px; color: var(--muted, #a1a7b3); line-height: 1.5; }
.bp-pos { color: var(--green, #2ecc71); }
.bp-neg { color: var(--red, #e74c3c); }
.bp-row { display: flex; align-items: center; gap: 10px; padding: 7px 0; border-bottom: 1px solid rgba(255,255,255,0.04); font-size: 13px; }
.bp-row:last-child { border-bottom: none; }
.bp-row-name { flex: 1; font-weight: 600; }
.bp-row-val { font-weight: 700; font-variant-numeric: tabular-nums; }
.bp-empty { padding: 14px; text-align: center; color: var(--muted, #a1a7b3); font-size: 12px; border: 1px dashed rgba(255,255,255,0.12); border-radius: 10px; }
.bp-ico { width: 28px; height: 28px; display: inline-flex; align-items: center; justify-content: center; border-radius: 9px; border: 1px solid; background: rgba(255,255,255,0.03); flex-shrink: 0; }
.bp-budget { display: flex; gap: 10px; align-items: center; padding: 6px 0; }
.bp-budget.over .bp-pct { color: var(--red, #e74c3c); font-weight: 800; }
.bp-budget-main { flex: 1; display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.bp-budget-top { display: flex; justify-content: space-between; font-size: 12px; gap: 8px; font-variant-numeric: tabular-nums; }
.bp-bar-wrap { height: 8px; background: rgba(255,255,255,0.06); border-radius: 999px; overflow: hidden; }
.bp-bar { display: block; height: 100%; background: linear-gradient(90deg, var(--brand, #7c5cff), #a78bfa); border-radius: 999px; }
.bp-budget.over .bp-bar { background: linear-gradient(90deg, var(--red, #e74c3c), #ff7b6b); }
.bp-pct { font-size: 12px; font-variant-numeric: tabular-nums; min-width: 44px; text-align: right; }
.bp-mini { background: transparent; border: 1px solid rgba(255,255,255,0.12); border-radius: 8px; color: var(--muted, #a1a7b3); padding: 6px 9px; cursor: pointer; min-height: 34px; font-size: 11px; font-weight: 700; }
.bp-mini.on { color: var(--green, #2ecc71); border-color: rgba(46,204,113,0.4); }
.bp-editor { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 8px; }
.bp-input { background: var(--bg, #0f1218); border: 1px solid var(--soft, #202633); color: var(--text, #e7eaf0); padding: 9px 10px; border-radius: 10px; font-size: 13px; min-height: 42px; flex: 1; min-width: 120px; font-family: inherit; }
.bp-input:focus { outline: none; border-color: var(--brand, #7c5cff); }
.bp-btn { background: linear-gradient(135deg, #7c5cff, #6d4df2); color: #fff; border: none; border-radius: 11px; font-weight: 800; font-size: 13px; padding: 10px 14px; min-height: 42px; cursor: pointer; }
.bp-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.bp-btn-ghost { display: inline-flex; align-items: center; gap: 6px; background: rgba(255,255,255,0.03); border: 1px solid #2a3246; color: var(--text, #e7eaf0); border-radius: 11px; font-weight: 700; font-size: 13px; padding: 10px 14px; min-height: 42px; cursor: pointer; text-decoration: none; }
.bp-btn-ghost:hover { border-color: var(--brand, #7c5cff); }
.bp-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 8px; }

.bp-rec-summary { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.bp-rec-stat { display: flex; flex-direction: column; gap: 3px; padding: 10px 12px; border-radius: 12px; background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.07); }
.bp-rec-stat span { font-size: 11px; color: var(--muted, #a1a7b3); }
.bp-rec-stat strong { font-size: 15px; font-weight: 800; font-variant-numeric: tabular-nums; }
.bp-rec-list { display: flex; flex-direction: column; gap: 6px; }
.bp-rec-row { display: flex; align-items: center; gap: 10px; padding: 9px 10px; border-radius: 12px; background: rgba(255,255,255,0.025); border: 1px solid rgba(255,255,255,0.07); }
.bp-rec-row.editing { border-color: rgba(124,92,255,0.5); background: rgba(124,92,255,0.06); }
.bp-rec-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
.bp-rec-name { font-size: 13px; font-weight: 700; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bp-rec-sub { font-size: 11px; color: var(--muted, #a1a7b3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.bp-rec-amt { font-size: 13px; font-weight: 800; font-variant-numeric: tabular-nums; white-space: nowrap; }
.bp-rec-mini { display: inline-flex; align-items: center; justify-content: center; width: 34px; padding: 0; flex-shrink: 0; }
.bp-rec-del { color: var(--red, #e74c3c); border-color: rgba(231,76,60,0.3); }
.bp-rec-form { display: flex; flex-direction: column; gap: 10px; margin-top: 4px; padding: 12px; border-radius: 12px; background: rgba(255,255,255,0.02); border: 1px solid rgba(255,255,255,0.07); }
.bp-rec-type { display: inline-flex; gap: 4px; padding: 3px; background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.08); border-radius: 10px; align-self: flex-start; }
.bp-rec-type-btn { border: none; background: transparent; color: var(--muted, #a1a7b3); font: inherit; font-size: 12px; font-weight: 700; padding: 7px 12px; border-radius: 8px; cursor: pointer; min-height: 36px; }
.bp-rec-type-btn.active.exp { background: rgba(231,76,60,0.18); color: #ff9a8f; }
.bp-rec-type-btn.active.inc { background: rgba(46,204,113,0.18); color: #7bed9f; }
.bp-rec-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(135px, 1fr)); gap: 10px; align-items: end; }
.bp-field { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.bp-field > span { font-size: 11px; font-weight: 700; color: var(--muted, #a1a7b3); }
.bp-field-grow { grid-column: span 2; }
.bp-field-day .bp-input { max-width: 100px; }
.bp-rec-form-actions { display: flex; gap: 8px; flex-wrap: wrap; }
.bp-due-row { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; padding: 10px 12px; border-radius: 12px; background: rgba(225,177,44,0.08); border: 1px solid rgba(225,177,44,0.28); font-size: 12px; }
@media (max-width: 560px) {
  .bp-rec-summary { grid-template-columns: 1fr; }
  .bp-field-grow { grid-column: auto; }
  .bp-field-day .bp-input { max-width: none; }
  .bp-rec-row { flex-wrap: wrap; }
}
`;
if (typeof document !== 'undefined' && !document.getElementById('bp-styles')) {
  const style = document.createElement('style');
  style.id = 'bp-styles';
  style.textContent = BP_CSS;
  document.head.appendChild(style);
}
