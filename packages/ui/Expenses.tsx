// Gastos/Mobills (engine-driven). Ganhos + despesas com ícones por categoria,
// gráficos (pizza/barras/linha), orçamento mensal, recorrentes, filtros,
// editar/deletar, categorias customizáveis. UI compõe selectors do motor.
// Mobile-first 360px.
//
// Fonte: DOCS/10_MODULES/gastos/00-spec.md (G1–G9).

import { fmtMoney as fmtMoneyShared } from './currency';
function fmtMoney(v: number | string | Array<number | string>, cur = 'R$'): string { return fmtMoneyShared(v, cur); }
import React, { useEffect, useMemo, useRef, useState } from 'react';
import type {
  Account,
  BankEntry,
  Card,
  CategoryDef,
  MonthCompare,
  Transaction,
  TransactionKind,
} from '@apps/lib/db';
import {
  House, UtensilsCrossed, Car, HeartPulse, Gamepad2, Landmark, TrendingUp, TrendingDown,
  Briefcase, GraduationCap, Tag, Wallet, Pencil, Trash2, Plus, Coins, Gift,
  Receipt, ChevronLeft, ChevronRight, ChevronDown, Check,
  Search, SlidersHorizontal, MoreHorizontal, ArrowLeftRight, Upload,
} from 'lucide-react';
import {
  computeFreeCash, expensesByCategory, incomeByKind, monthlySeries,
  budgetStatus, categoryOf, recurringDue, detectRecurringCandidates, compareMonths,
  parseBankFile, buildBankImport,
  pendingBills, pendingSummary, merchantRanking,
  DEFAULT_CATEGORIES, parseAmount, subcategoriesOf, invoiceStatus,
  openingBalance, dailyBalance, upcomingBills, upcomingSummary,
  detectCsvColumns, DEFAULT_IMPORT_RULES,
  detectBankProfile, parseStatementLines, reconcileStatement, DEFAULT_BANK_PROFILES,
  cleanOcrLines, guessBankKeyword, correctionsToLearn,
  PERSONAL_INCOME_KINDS, PERSONAL_EXPENSE_KINDS,
} from '@apps/lib/db';
import type { ImportRule, CsvMapping, BankProfile, ParsedStatement, Reconciliation, BankMapEntry } from '@apps/lib/db';
import QuickAddExpense from './QuickAddExpense';
import { CATEGORY_ICONS, CATEGORY_COLORS } from './categoryIcons';
import { usePeriod } from '@apps/state';
import { useToast } from './Toast';

const ICONS = CATEGORY_ICONS;
const COLORS = CATEGORY_COLORS;

const INCOME_META: Record<string, { label: string; icon: string; color: string }> = {
  payout_in: { label: 'Payouts', icon: 'Wallet', color: 'green' },
  rebate: { label: 'Rebates', icon: 'Coins', color: 'green' },
  income: { label: 'Outros ganhos', icon: 'Gift', color: 'blue' },
  dividend: { label: 'Dividendos', icon: 'Coins', color: 'blue' },
  option_premium: { label: 'Opções (prêmios)', icon: 'TrendingUp', color: 'brand' },
};

// H5 — rótulo do estado da fatura.
const INVOICE_LABEL: Record<string, string> = {
  aberta: 'Aberta',
  fechada: 'Fechada',
  paga: 'Paga',
  parcial: 'Parcial',
};

interface CatIconProps {
  name: string;
  color: string;
  size?: number;
}

function CatIcon({ name, color, size = 18 }: CatIconProps) {
  const Cmp = ICONS[name] ?? Tag;
  return (
    <span className="ex-ico" style={{ color: COLORS[color] || COLORS.gray, borderColor: COLORS[color] || COLORS.gray }}>
      <Cmp size={size} strokeWidth={2} />
    </span>
  );
}


function ymKey(year: number, month: number): string {
  return `${year}-${String(month).padStart(2, '0')}`;
}

function shiftMonth(year: number, month: number, delta: number): { year: number; month: number } {
  const d = new Date(year, month - 1 + delta, 1);
  return { year: d.getFullYear(), month: d.getMonth() + 1 };
}

const MONTHS_PT = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
const MONTHS_FULL_PT = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
const ACCOUNT_KIND_LABEL: Record<string, string> = {
  bank: 'Banco',
  wallet: 'Carteira',
  investment: 'Investimento',
  crypto: 'Cripto',
  cash: 'Dinheiro',
};

interface ExpenseFormAttachment {
  name: string;
  dataUrl: string;
}

interface ExpenseForm {
  type: string;
  category: string;
  accountId: string;
  amount: string;
  date: string;
  note: string;
  recur: boolean;
  recurDay: number | string;
  recurEvery: number | string;
  attachments: Record<string, ExpenseFormAttachment>;
  paid: boolean;
  dueDate: string;
  card: string;
  cardId: string;
  installmentCount: string;
  tags: string;
  merchant: string;
}

function emptyForm(): ExpenseForm {
  return {
    type: 'expense', category: 'moradia', accountId: '', amount: '', date: '', note: '',
    recur: false, recurDay: new Date().getDate(), recurEvery: 1, attachments: {},
    // D1/D2/D4
    paid: true, dueDate: '', card: '', cardId: '', installmentCount: '', tags: '', merchant: '',
  };
}

// A2 — limite por anexo (300KB) com compressão client-side para imagens.
const ATTACH_MAX_BYTES = 300 * 1024;

function compressImage(file: File, maxBytes: number = ATTACH_MAX_BYTES): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    if (!file.type.startsWith('image/')) {
      if (file.size <= maxBytes) {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('leitura'));
        reader.readAsDataURL(file);
        return;
      }
      reject(new Error('arquivo maior que 300KB'));
      return;
    }
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, 1280 / Math.max(img.width, img.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(url);
          reject(new Error('compressão'));
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(url);
        let quality = 0.8;
        let dataUrl = '';
        for (let i = 0; i < 4; i += 1) {
          dataUrl = canvas.toDataURL('image/jpeg', quality);
          // base64 ≈ 4/3 do binário
          if (dataUrl.length * 0.75 <= maxBytes) break;
          quality -= 0.2;
        }
        if (dataUrl.length * 0.75 <= maxBytes) resolve(dataUrl);
        else reject(new Error('imagem maior que 300KB mesmo comprimida'));
      } catch {
        URL.revokeObjectURL(url);
        reject(new Error('compressão'));
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('imagem inválida'));
    };
    img.src = url;
  });
}

/**
 * @param {object} props
 * @param {Array<object>} [props.txs] todas as transactions
 * @param {Array<object>} [props.categories]
 * @param {object} [props.budgets] { [ym]: { [catId]: amount } }
 * @param {Array<object>} [props.accounts]
 * @param {(input:object)=>void} [props.onAdd]
 * @param {(id:string,patch:object)=>void} [props.onUpdate]
 * @param {(id:string)=>void} [props.onDelete]
 * @param {(tx:object)=>void} [props.onRestore] — desfazer exclusão
 * @param {(ym:string,catId:string,amount:number)=>void} [props.onSaveBudget]
 * @param {(cat:object)=>void} [props.onSaveCategory]
 * @param {(templateId:string,ym:string)=>void} [props.onGenerate]
 * @param {(id:string,day:number)=>void} [props.onMakeRecurring] — A1: tornar recorrente
 * @param {object} [props.savingsGoal] — A4: { [ym]: amount }
 * @param {(ym:string,amount:number)=>void} [props.onSaveSavingsGoal] — A4
 * @param {(entries:Array<object>)=>void} [props.onImportBatch] — A3: importar extrato
 * @param {Array<string>} [props.rolloverCats] — B1: opt-in de rollover por categoria
 * @param {(catId:string)=>void} [props.onToggleRollover] — B1
 * @param {Array<object>} [props.cards] #1: cartões cadastrados (entidade `Card`)
 * @param {string} [props.currency]
 * @param {boolean} [props.loading]
 */
interface ImportPreviewEntry extends BankEntry {
  categoryId: string | null;
  kind: TransactionKind | undefined;
}

interface ImportPreview {
  entries: ImportPreviewEntry[];
  skipped: number;
  errors: string[];
}

interface TransferForm {
  from: string;
  to: string;
  amount: string;
  date: string;
  note: string;
}

interface ExpensesProps {
  txs?: Transaction[];
  categories?: CategoryDef[];
  budgets?: Record<string, Record<string, number>>;
  accounts?: Account[];
  cards?: Card[];
  onAdd?: (input: Partial<Transaction>) => void;
  onUpdate?: (id: string, patch: Partial<Transaction>) => void;
  onDelete?: (id: string) => void;
  onRestore?: (tx: Transaction) => void;
  onSaveBudget?: (ym: string, catId: string, amount: number) => void;
  onSaveCategory?: (cat: CategoryDef) => void;
  onGenerate?: (templateId: string, ym: string) => void;
  onMakeRecurring?: (id: string, day: number) => void;
  savingsGoal?: Record<string, number>;
  onSaveSavingsGoal?: (ym: string, amount: number) => void;
  onImportBatch?: (entries: Array<{ date: string; amount: number; description: string; kind: string; categoryId: string | null; externalId?: string }>, meta?: { accountId: string; currency: string; learn?: Array<{ description: string; categoryId: string | null }>; learnBank?: { keyword: string; profileId: string } | null }) => void;
  importRules?: ImportRule[];
  bankProfiles?: BankProfile[];
  bankMap?: BankMapEntry[];
  rolloverCats?: string[];
  onToggleRollover?: (catId: string) => void;
  onAddInstallments?: (input: { accountId: string; currency: string; totalAmount: number; count: number; category: string; card?: string; cardId?: string; note?: string; firstDate: string }) => void;
  onUpdateSeries?: (groupId: string, patch: Partial<Transaction>, fromN?: number) => void;
  onDeleteSeries?: (groupId: string, fromN?: number) => void;
  onTransfer?: (input: { fromAccountId: string; toAccountId: string; amount: number; currency: string; date?: string; note?: string }) => void;
  onPayInvoice?: (input: { cardId: string; competencia: string; accountId: string; amount: number; currency: string; note?: string }) => void;
  currency?: string;
  loading?: boolean;
}
export default function Expenses({
  txs = [], categories = [], budgets = {}, accounts = [], cards = [],
  onAdd, onUpdate, onDelete, onRestore, onSaveBudget, onSaveCategory, onGenerate,
  onMakeRecurring, savingsGoal = {}, onSaveSavingsGoal, onImportBatch,
  importRules = DEFAULT_IMPORT_RULES,
  bankProfiles = DEFAULT_BANK_PROFILES,
  bankMap = [],
  rolloverCats = [], onToggleRollover, onAddInstallments, onTransfer, onPayInvoice, onUpdateSeries, onDeleteSeries,
  currency = 'USD', loading = false,
}: ExpensesProps) {
  const now = new Date();
  const { period, setPeriod } = usePeriod();
  const { toast } = useToast();
  const [ym, setYm] = useState({ year: now.getFullYear(), month: now.getMonth() + 1 });
  const [typeFilter, setTypeFilter] = useState('all');
  const [catFilter, setCatFilter] = useState('');
  const [q, setQ] = useState('');
  const [groupBy, setGroupBy] = useState('cat');
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<ExpenseForm>(emptyForm());
  const [undo, setUndo] = useState<{ tx: Transaction } | null>(null);
  const [showTransfer, setShowTransfer] = useState(false);
  const [transfer, setTransfer] = useState<TransferForm>({ from: '', to: '', amount: '', date: '', note: '' });
  // I5 — filtros avançados + exportar.
  const [showAdv, setShowAdv] = useState(false);
  const [adv, setAdv] = useState({ accountId: '', cardId: '', status: 'all', tag: '', min: '', max: '' });
  // I1 — diálogo de escopo da série de parcelas.
  const [seriesDialog, setSeriesDialog] = useState<null | { mode: 'edit' | 'delete'; groupId: string; fromN: number; patch?: Partial<Transaction>; tx: Transaction }>(null);
  // Conta padrão no topo (usada pelo Quick Add e pré-preenchida no Novo).
  // Contas de propfirm (kind='prop') ficam de fora do Gastos.
  const personalAccounts = useMemo(
    () => (accounts ?? [])
      .filter((a) => a.kind !== 'prop' && !a.disabled && !a.hidden)
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')),
    [accounts],
  );
  const [quickAccountId, setQuickAccountId] = useState(() => {
    try { return localStorage.getItem('expense:selected-account') || ''; } catch { return ''; }
  });
  const [accountPickerOpen, setAccountPickerOpen] = useState(false);
  const [accountQuery, setAccountQuery] = useState('');
  const [monthPickerOpen, setMonthPickerOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [pickerYear, setPickerYear] = useState(() => new Date().getFullYear());
  const accountPickerRef = useRef<HTMLDivElement | null>(null);
  const monthPickerRef = useRef<HTMLDivElement | null>(null);
  const moreRef = useRef<HTMLDivElement | null>(null);
  const selectQuickAccount = (id: string) => {
    setQuickAccountId(id);
    try { localStorage.setItem('expense:selected-account', id); } catch { /* noop */ }
  };
  useEffect(() => {
    if (!personalAccounts.length) return;
    if (quickAccountId && personalAccounts.some((a) => a.id === quickAccountId)) return;
    let lastAcc = '';
    try { lastAcc = JSON.parse(localStorage.getItem('expense:quick:last') || 'null')?.accountId || ''; } catch { /* noop */ }
    const next = personalAccounts.some((a) => a.id === lastAcc) ? lastAcc : personalAccounts[0].id;
    setQuickAccountId(next);
  }, [personalAccounts, quickAccountId]);
  useEffect(() => {
    if (!accountPickerOpen && !monthPickerOpen && !moreOpen) return undefined;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (accountPickerRef.current && !accountPickerRef.current.contains(target)) setAccountPickerOpen(false);
      if (monthPickerRef.current && !monthPickerRef.current.contains(target)) setMonthPickerOpen(false);
      if (moreRef.current && !moreRef.current.contains(target)) setMoreOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setAccountPickerOpen(false);
        setMonthPickerOpen(false);
        setMoreOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [accountPickerOpen, monthPickerOpen, moreOpen]);
  useEffect(() => {
    if (monthPickerOpen) setPickerYear(ym.year);
  }, [monthPickerOpen, ym.year]);

  // I5 — sincroniza o mês do ledger com o PERÍODO global (consistência entre telas).
  useEffect(() => {
    if (period.mode === 'month' && period.ym) {
      const [y, m] = period.ym.split('-').map(Number);
      setYm((s) => (s.year === y && s.month === m ? s : { year: y, month: m }));
    }
  }, [period.mode, period.ym]);
  const goMonth = (delta: number): void => {
    const next = shiftMonth(ym.year, ym.month, delta);
    setYm(next);
    setPeriod({ mode: 'month', ym: ymKey(next.year, next.month) });
  };
  const goToMonth = (year: number, month: number): void => {
    setYm({ year, month });
    setPeriod({ mode: 'month', ym: ymKey(year, month) });
  };

  const cats = categories.length ? categories : DEFAULT_CATEGORIES;
  const catById = useMemo(() => {
    const m = new Map(cats.map((c) => [c.id, c]));
    m.set('outros', { id: 'outros', name: 'Outros', icon: 'Tag', color: 'gray' });
    return m;
  }, [cats]);

  const key = ymKey(ym.year, ym.month);
  const fc = useMemo(() => computeFreeCash(txs, key), [txs, key]);
  const groups = useMemo(() => expensesByCategory(txs, key, cats), [txs, key, cats]);
  const gains = useMemo(() => incomeByKind(txs, key), [txs, key]);
  const series = useMemo(() => monthlySeries(txs, 6, key), [txs, key]);
  const monthBudgets = budgets[key] || {};
  const bStatus = useMemo(() => budgetStatus(txs, monthBudgets, key, cats), [txs, monthBudgets, key, cats]);
  const due = useMemo(() => recurringDue(txs, key), [txs, key]);
  // A1 — candidatas a recorrente (mesma categoria+valor em 3+ meses).
  const candidates = useMemo(() => detectRecurringCandidates(txs, cats), [txs, cats]);
  // A4 — comparativo com o mês passado + meta de economia.
  const comparison = useMemo(() => compareMonths(txs, key, cats), [txs, key, cats]);
  const goal = savingsGoal[key] ?? 0;
  const worstRise = useMemo(() => comparison.filter((r): r is MonthCompare & { deltaPct: number } => r.deltaPct != null && r.deltaPct > 0).sort((a, b) => b.deltaPct - a.deltaPct)[0] ?? null, [comparison]);

  const filteredGroups = useMemo(() => {
    let g = groups;
    if (typeFilter === 'income') return [];
    if (catFilter) g = g.filter((x) => x.categoryId === catFilter);
    return g;
  }, [groups, typeFilter, catFilter]);  const monthTxs = useMemo(() => {
    // Lançamentos pessoais (Mobills): despesas/receitas pessoais + transferências.
    // Comissões/swaps/fees de trading e custos de firm ficam no ledger do Trading.
    let list = txs.filter((t) => (t.date || '').slice(0, 7) === key
      && (PERSONAL_INCOME_KINDS.has(t.kind) || PERSONAL_EXPENSE_KINDS.has(t.kind) || t.kind === 'transfer'));
    if (typeFilter === 'income') list = list.filter((t) => PERSONAL_INCOME_KINDS.has(t.kind));
    if (typeFilter === 'expense') list = list.filter((t) => PERSONAL_EXPENSE_KINDS.has(t.kind));
    if (catFilter) list = list.filter((t) => (categoryOf(t, cats) ?? 'outros') === catFilter);
    // I5 — filtros avançados.
    if (adv.accountId) list = list.filter((t) => t.accountId === adv.accountId);
    if (adv.cardId) list = list.filter((t) => (t.cardId || t.card) === adv.cardId);
    if (adv.status === 'paid') list = list.filter((t) => t.paid !== false);
    if (adv.status === 'pending') list = list.filter((t) => t.paid === false);
    if (adv.tag) list = list.filter((t) => (t.tags ?? []).some((x) => x.toLowerCase() === adv.tag.toLowerCase()));
    const mn = adv.min !== '' ? Number(adv.min) : null;
    const mx = adv.max !== '' ? Number(adv.max) : null;
    if (mn != null && Number.isFinite(mn)) list = list.filter((t) => Math.abs(t.amount) >= mn);
    if (mx != null && Number.isFinite(mx)) list = list.filter((t) => Math.abs(t.amount) <= mx);
    const ql = q.trim().toLowerCase();
    if (ql) {
      list = list.filter((t) =>
        (t.note ?? '').toLowerCase().includes(ql)
        || (t.merchant ?? '').toLowerCase().includes(ql)
        || (catById.get(categoryOf(t, cats) ?? 'outros')?.name ?? '').toLowerCase().includes(ql),
      );
    }
    return list.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  }, [txs, key, typeFilter, catFilter, cats, q, catById, adv]);

  // Progresso de orçamento consolidado (topo da página).
  const budgetTotals = useMemo(() => {
    const budget = bStatus.reduce((s, b) => s + (b.budget || 0), 0);
    const spent = bStatus.reduce((s, b) => s + (b.spent || 0), 0);
    return { budget, spent, pct: budget > 0 ? Math.round((spent / budget) * 100) : 0, over: budget > 0 && spent > budget };
  }, [bStatus]);

  // Com busca ativa, esconde grupos sem lançamento correspondente.
  const listGroups = useMemo(() => {
    if (!q.trim()) return filteredGroups;
    return filteredGroups.filter((g) => monthTxs.some((t) => t.kind === 'expense' && (categoryOf(t, cats) ?? 'outros') === g.categoryId));
  }, [filteredGroups, monthTxs, q, cats]);
  const listGains = useMemo(() => {
    if (!q.trim()) return gains;
    return gains.filter((g) => monthTxs.some((t) => t.kind === g.kind));
  }, [gains, monthTxs, q]);

  // D1 — contas a pagar/receber (títulos pendentes, qualquer mês; atraso em destaque).
  const bills = useMemo(() => pendingBills(txs), [txs]);
  const billSummary = useMemo(() => pendingSummary(txs), [txs]);
  // H9 — próximos vencimentos (janela de 15 dias) = pendentes + recorrentes.
  const upcoming = useMemo(() => upcomingBills(txs, undefined, 15).slice(0, 10), [txs]);
  const upcomingSum = useMemo(() => upcomingSummary(txs, undefined, 15), [txs]);
  // D2 — fatura por cartão no mês (despesas pagas + pendentes do cartão).
  const cardTotals = useMemo(() => {
    const acc = new Map<string, number>();
    for (const t of txs) {
      const cardKey = t.cardId || t.card;
      if (t.kind !== 'expense' || !cardKey) continue;
      if (t.date.slice(0, 7) !== key) continue;
      acc.set(cardKey, (acc.get(cardKey) ?? 0) + Math.abs(t.amount));
    }
    return [...acc.entries()]
      .map(([cardKey, total]) => ({ cardKey, card: cards.find((c) => c.id === cardKey)?.name || cardKey, total }))
      .sort((a, b) => b.total - a.total);
  }, [txs, key, cards]);
  // D4 — onde mais gastei (estabelecimento derivado da nota).
  const merchants = useMemo(() => merchantRanking(txs, key, 6), [txs, key]);
  // H5 — estado da fatura por cartão (aberta/fechada/paga/parcial) — seletor puro.
  const cardInvoices = useMemo(
    () => cards
      .map((c) => ({ card: c, status: invoiceStatus(c, txs) }))
      .filter((x) => x.status.total > 0 || x.status.pago > 0)
      .sort((a, b) => b.status.total - a.status.total),
    [cards, txs],
  );
  // D3 — lançamentos agrupados por dia (extrato).
  const dayGroups = useMemo(() => {
    const acc = new Map<string, { day: string; items: Transaction[]; total: number }>();
    for (const t of monthTxs) {
      const day = (t.date || '').slice(0, 10);
      const cur = acc.get(day) ?? { day, items: [] as Transaction[], total: 0 };
      cur.items.push(t);
      cur.total += Number(t.amount) || 0;
      acc.set(day, cur);
    }
    return [...acc.values()].sort((a, b) => b.day.localeCompare(a.day));
  }, [monthTxs]);
  // H8 — saldo acumulado por dia (extrato). Saldo inicial = meses anteriores ao mês.
  const dayOpening = useMemo(() => openingBalance(txs, key), [txs, key]);
  const dayBalance = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of dailyBalance(txs, [key], dayOpening)) map.set(r.day, r.balance);
    return map;
  }, [txs, key, dayOpening]);

  const setF = <K extends keyof ExpenseForm>(k: K, v: ExpenseForm[K]): void => setForm((f) => ({ ...f, [k]: v }));

  const startAdd = () => {
    setEditingId(null);
    const preferred = quickAccountId && personalAccounts.some((a) => a.id === quickAccountId)
      ? quickAccountId
      : (personalAccounts[0]?.id ?? '');
    setForm({ ...emptyForm(), accountId: preferred });
    setShowForm(true);
  };

  const [attachError, setAttachError] = useState<string | null>(null);
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null);
  const [goalInput, setGoalInput] = useState('');
  // H10 — conta/moeda do lote + mapeamento de coluna quando a auto-detecção falha.
  const [importAccountId, setImportAccountId] = useState(() => {
    try { return localStorage.getItem('expense:import-account') || ''; } catch { return ''; }
  });
  const [importCurrency, setImportCurrency] = useState('USD');
  const [importMapping, setImportMapping] = useState<{ headers: string[]; raw: string } | null>(null);
  const [mapCols, setMapCols] = useState<CsvMapping>({ date: 0, desc: 1, amount: 2 });
  // Fase 1 — import de PDF: linhas extraídas + perfil + reconciliação (checksum).
  const [pdfState, setPdfState] = useState<null | { lines: string[]; profileId: string; detectedProfileId: string; reconcile: Reconciliation; bankName: string }>(null);
  // Fase 2 — OCR de foto: progresso + origem (para o aviso de best-effort).
  const [ocrBusy, setOcrBusy] = useState<string | null>(null);
  const [ocrUsed, setOcrUsed] = useState(false);

  useEffect(() => {
    if (!importAccountId && personalAccounts[0]) setImportAccountId(personalAccounts[0].id);
  }, [personalAccounts, importAccountId]);

  const buildPreview = (entries: BankEntry[]): void => {
    const existing = txs.map((t) => ({ date: t.date, amount: t.amount, note: t.note ?? '', externalId: t.externalId }));
    const { result, kinds } = buildBankImport(entries, existing, importRules);
    setImportPreview({
      entries: result.entries.map((en) => ({
        ...en,
        categoryId: en.amount < 0 ? (en.suggestedCategory ?? null) : null,
        kind: kinds.get(en.key),
      })),
      skipped: result.skippedDupes,
      errors: result.errors,
    });
  };

  // Fase 1/3 — parseia as linhas do PDF/OCR com o perfil escolhido/detectado (consulta o
  // mapa aprendido) e monta a prévia.
  const runPdf = (lines: string[], profileId: string): void => {
    const text = lines.join('\n');
    const detected = detectBankProfile(text, bankProfiles, bankMap);
    const prof = (profileId && bankProfiles.find((p) => p.id === profileId))
      || detected
      || bankProfiles[0];
    const parsed: ParsedStatement = parseStatementLines(lines, prof);
    setPdfState({ lines, profileId: prof.id, detectedProfileId: detected?.id ?? '', reconcile: reconcileStatement(parsed), bankName: prof.name });
    const entries: BankEntry[] = parsed.entries.map((e) => ({
      date: e.date,
      amount: e.amount,
      description: e.description,
      suggestedCategory: null,
      key: `${e.date.slice(0, 10)}|${e.amount.toFixed(2)}|${e.description.slice(0, 40)}`,
    }));
    buildPreview(entries);
  };

  const startEdit = (t: Transaction): void => {
    const isExp = t.kind === 'expense';
    setEditingId(t.id);
    setForm({
      type: isExp ? 'expense' : 'income',
      category: categoryOf(t, cats) ?? 'moradia',
      accountId: t.accountId ?? '',
      amount: String(Math.abs(t.amount ?? 0)),
      date: (t.date || '').slice(0, 16),
      note: isExp && t.note ? t.note : (t.note ?? ''),
      recur: false,
      recurDay: new Date().getDate(),
      recurEvery: t.recurrence?.everyMonths ?? 1,
      attachments: { ...(t.attachments as unknown as Record<string, ExpenseFormAttachment> | undefined ?? {}) },
      paid: t.paid !== false,
      dueDate: (t.dueDate || '').slice(0, 16),
      card: t.card ?? '',
      cardId: t.cardId ?? '',
      installmentCount: '',
      tags: (t.tags ?? []).join(', '),
      merchant: t.merchant ?? '',
    });
    setAttachError(null);
    setShowForm(true);
  };

  const handleSave = () => {
    const amt = parseAmount(form.amount);
    if (amt == null || amt <= 0 || !form.accountId) return;
    const attachments = form.attachments && Object.keys(form.attachments).length > 0 ? form.attachments : undefined;
    const tags = form.tags.split(',').map((s) => s.trim()).filter(Boolean);
    const base = {
      accountId: form.accountId,
      amount: amt,
      date: form.date ? new Date(form.date).toISOString() : new Date().toISOString(),
      note: form.note.trim() || undefined,
      attachments,
      paid: form.paid,
      dueDate: form.dueDate ? new Date(form.dueDate).toISOString() : undefined,
      card: form.card.trim() || undefined,
      cardId: form.cardId || undefined,
      tags: tags.length ? tags : undefined,
      merchant: form.merchant.trim() || undefined,
    };
    if (editingId) {
      const patch: Partial<Transaction> = form.type === 'expense'
        ? { category: form.category, ...base }
        : { ...base };
      const editingTx = txs.find((x) => x.id === editingId);
      if (editingTx?.installments?.groupId && onUpdateSeries) {
        // I1 — pergunta se edita só esta ou a série (esta e as futuras).
        setSeriesDialog({ mode: 'edit', groupId: editingTx.installments.groupId, fromN: editingTx.installments.n, patch, tx: editingTx });
        setShowForm(false);
        setEditingId(null);
        setForm(emptyForm());
        return;
      }
      onUpdate?.(editingId, patch);
    } else if (form.type === 'expense') {
      const parts = Number(form.installmentCount);
      const recurrence = form.recur
        ? { freq: 'monthly', day: Math.min(31, Math.max(1, Number(form.recurDay) || 1)), everyMonths: Math.max(1, Number(form.recurEvery) || 1) }
        : undefined;
      if (parts >= 2 && onAddInstallments) {
        // D2 — parcelamento: N parcelas mensais (contas a pagar).
        onAddInstallments({
          accountId: form.accountId, currency: 'USD', totalAmount: amt, count: parts,
          category: form.category, card: base.card, cardId: base.cardId, note: base.note,
          firstDate: base.dueDate ?? base.date,
        });
      } else {
        onAdd?.({
          kind: 'expense', ...base, amount: amt, category: form.category,
          recurrence,
        });
      }
    } else {
      const recurrence = form.recur
        ? { freq: 'monthly', day: Math.min(31, Math.max(1, Number(form.recurDay) || 1)), everyMonths: Math.max(1, Number(form.recurEvery) || 1) }
        : undefined;
      onAdd?.({ kind: 'income', ...base, amount: amt, recurrence });
    }
    setShowForm(false);
    setEditingId(null);
    setForm(emptyForm());
  };

  // D5 — transferência entre carteiras (dupla entrada).
  const handleTransfer = () => {
    const amt = parseAmount(transfer.amount);
    if (amt == null || !(amt > 0) || !transfer.from || !transfer.to || transfer.from === transfer.to) return;
    onTransfer?.({
      fromAccountId: transfer.from, toAccountId: transfer.to, amount: amt, currency: 'USD',
      date: transfer.date ? new Date(transfer.date).toISOString() : undefined,
      note: transfer.note.trim() || undefined,
    });
    setTransfer({ from: '', to: '', amount: '', date: '', note: '' });
    setShowTransfer(false);
  };

  // A2 — anexa arquivo ao form (comprime imagem; erro visível, nunca alert()).
  const handleAttach = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    setAttachError(null);
    try {
      const dataUrl = await compressImage(file);
      setForm((f) => ({ ...f, attachments: { ...(f.attachments ?? {}), [file.name]: { name: file.name, dataUrl } } }));
    } catch (e) {
      setAttachError(e instanceof Error ? e.message : 'anexo inválido');
    }
  };

  const removeAttach = (name: string): void => {
    setForm((f) => {
      const next = { ...(f.attachments ?? {}) };
      delete next[name];
      return { ...f, attachments: next };
    });
  };

  const handleDelete = (t: Transaction): void => {
    setUndo({ tx: t });
    onDelete?.(t.id);
    setTimeout(() => setUndo((u) => (u && u.tx.id === t.id ? null : u)), 8000);
  };

  // I1 — excluir/editar com escopo da série de parcelas.
  const requestDelete = (t: Transaction): void => {
    if (t.installments?.groupId && onDeleteSeries) {
      setSeriesDialog({ mode: 'delete', groupId: t.installments.groupId, fromN: t.installments.n, tx: t });
      return;
    }
    handleDelete(t);
  };

  // A3/H10 — importa extrato (OFX/CSV/QIF): parse + preview com categoria editável + dedup.
  const importFileRef = React.useRef<HTMLInputElement | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const handleImportFile = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    setImportError(null);
    setImportMapping(null);
    setPdfState(null);
    setOcrUsed(false);
    try {
      // Fase 2 — foto/print: OCR no dispositivo (best-effort; sempre revisar).
      if (file.type.startsWith('image/')) {
        setOcrBusy('Preparando imagem…');
        try {
          const ocrMod = await import('@apps/lib/db/ocr');
          const raw = await ocrMod.ocrImageToLines(file, (p) => {
            const pct = Math.round((p.progress || 0) * 100);
            setOcrBusy(`Lendo a imagem… ${pct}%`);
          });
          const lines = cleanOcrLines(raw);
          if (!lines.length) { setImportError('Não consegui ler texto na imagem. Tente uma foto nítida, só da tabela, com boa luz.'); return; }
          setOcrUsed(true);
          runPdf(lines, '');
        } finally {
          setOcrBusy(null);
        }
        return;
      }
      // Fase 1 — PDF (fatura/extrato digital): extrai texto no dispositivo e parseia.
      const pdfMod = await import('@apps/lib/db/pdfText');
      if (await pdfMod.isPdfFile(file)) {
        const lines = await pdfMod.extractPdfLines(file);
        if (!lines.length) { setImportError('Não encontrei texto no PDF (pode ser escaneado — use a foto/OCR).'); return; }
        runPdf(lines, '');
        return;
      }
      const text = await file.text();
      const entries = parseBankFile(text);
      if (entries.length === 0 && /[,;]/.test(text)) {
        // H10 — CSV sem auto-detecção: oferece escolher as colunas.
        const det = detectCsvColumns(text);
        setImportMapping({ headers: det.headers, raw: text });
        const n = Math.max(0, det.headers.length - 1);
        setMapCols({ date: 0, desc: Math.min(1, n), amount: Math.min(2, n) });
        return;
      }
      buildPreview(entries);
    } catch (e) {
      setImportError(e instanceof Error ? e.message : 'arquivo inválido');
    }
  };

  const applyMapping = (): void => {
    if (!importMapping) return;
    const entries = parseBankFile(importMapping.raw, mapCols);
    if (entries.length === 0) { setImportError('Mapeamento não gerou lançamentos.'); return; }
    setImportMapping(null);
    buildPreview(entries);
  };

  if (loading) {
    return (
      <div className="ex-root ex-loading" role="status" aria-live="polite">
        <div className="ex-skeleton" />
        <div className="ex-skeleton" />
        <span className="ex-screen-reader">Carregando finanças…</span>
      </div>
    );
  }

  const hasFilter = q.trim() !== '' || catFilter !== '' || typeFilter !== 'all'
    || !!(adv.accountId || adv.cardId || adv.tag || adv.min || adv.max || adv.status !== 'all');
  const activeFilterCount = [catFilter, adv.accountId, adv.cardId, adv.tag, adv.min, adv.max, adv.status !== 'all' ? '1' : '']
    .filter(Boolean).length;
  const editingTx = editingId ? txs.find((x) => x.id === editingId) : null;

  const dateLabel = (day) => {
    const d = new Date(`${day}T12:00:00`);
    if (Number.isNaN(d.getTime())) return day;
    const wd = d.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '');
    return `${wd} · ${day.slice(8, 10)}/${day.slice(5, 7)}`;
  };

  const clearFilters = () => {
    setTypeFilter('all');
    setCatFilter('');
    setQ('');
    setAdv({ accountId: '', cardId: '', status: 'all', tag: '', min: '', max: '' });
  };

  const markBillPaid = async (b) => {
    const isIncome = b.tx.kind !== 'expense';
    const txMonth = String(b.tx.date || '').slice(0, 7);
    let where = ' na lista de lançamentos';
    if (txMonth && txMonth !== key) {
      const [yy, mm] = txMonth.split('-');
      const label = yy && mm ? `${MONTHS_FULL_PT[Number(mm) - 1] ?? ''} ${yy}`.trim() : txMonth;
      where = ` nos lançamentos de ${label}`;
    }
    try {
      await onUpdate?.(b.tx.id, { paid: true });
      toast(`${isIncome ? 'Recebido' : 'Pago'} — saiu das contas em aberto e está${where}.`);
    } catch (e) {
      toast(`Não foi possível atualizar: ${e instanceof Error ? e.message : e}`, { type: 'error' });
    }
  };

  const renderBill = (b) => {
    const cat = catById.get(categoryOf(b.tx, cats) ?? 'outros');
    const isIncome = b.tx.kind !== 'expense';
    const acct = personalAccounts.find((a) => a.id === b.tx.accountId)?.name;
    const extra = [
      b.tx.installments ? `parcela ${b.tx.installments.n}/${b.tx.installments.of}` : null,
      acct,
    ].filter(Boolean).join(' · ');
    return (
      <div key={b.tx.id} className={`ex-bill${b.overdue ? ' late' : ''}`}>
        <CatIcon name={isIncome ? 'Gift' : (cat?.icon ?? 'Tag')} color={isIncome ? 'green' : (cat?.color ?? 'gray')} size={16} />
        <div className="ex-bill-main">
          <span className="ex-bill-name">{b.tx.note || cat?.name || 'Lançamento'}</span>
          <span className="ex-bill-due">
            {b.overdue ? 'atrasado · ' : ''}não {isIncome ? 'recebido' : 'pago'} · vence {b.dueDate || b.tx.date.slice(0, 10)}
            {extra ? ` · ${extra}` : ''}
          </span>
        </div>
        <span className={`ex-bill-amount ${isIncome ? 'ex-pos-t' : 'ex-neg-t'}`}>{fmtMoney(Math.abs(b.tx.amount), currency)}</span>
        <button className="ex-btn ex-btn-sm ex-btn-primary" onClick={() => markBillPaid(b)}>
          {isIncome ? 'Receber' : 'Pagar'}
        </button>
      </div>
    );
  };

  const selectedAccount = personalAccounts.find((a) => a.id === quickAccountId) ?? null;
  const accountSearch = accountQuery.trim().toLowerCase();
  const filteredAccounts = personalAccounts.filter((a) => {
    if (!accountSearch) return true;
    return `${a.name} ${a.institution ?? ''} ${ACCOUNT_KIND_LABEL[a.kind] ?? a.kind}`.toLowerCase().includes(accountSearch);
  });
  const today = new Date();

  return (
    <div className={`ex-root${hasFilter ? ' ex-filtering' : ''}`}>
      {/* Mês em destaque + conta padrão (topo, estilo Mobills) */}
      <div className="ex-monthbar">
        <div className="ex-month-nav">
          <button type="button" className="ex-month-arrow" aria-label="Mês anterior" onClick={() => goMonth(-1)}>
            <ChevronLeft size={18} aria-hidden="true" />
          </button>
          <div className="ex-month-center" ref={monthPickerRef}>
            <button
              type="button"
              className="ex-month-title-btn"
              onClick={() => {
                setMonthPickerOpen((o) => !o);
                setAccountPickerOpen(false);
                setMoreOpen(false);
                setPickerYear(ym.year);
              }}
              aria-haspopup="dialog"
              aria-expanded={monthPickerOpen}
              aria-label="Escolher mês e ano"
            >
              <span className="ex-month-kicker">Lançamentos de</span>
              <span className="ex-month-title">
                {MONTHS_FULL_PT[ym.month - 1]} <span className="ex-month-year">{ym.year}</span>
                <ChevronDown size={15} className="ex-month-caret" aria-hidden="true" />
              </span>
            </button>
            {monthPickerOpen && (
              <div className="ex-month-pop" role="dialog" aria-label="Escolher mês e ano">
                <div className="ex-month-pop-head">
                  <button type="button" className="ex-month-pop-arrow" onClick={() => setPickerYear((y) => y - 1)} aria-label="Ano anterior">
                    <ChevronLeft size={16} aria-hidden="true" />
                  </button>
                  <span className="ex-month-pop-year">{pickerYear}</span>
                  <button type="button" className="ex-month-pop-arrow" onClick={() => setPickerYear((y) => y + 1)} aria-label="Próximo ano">
                    <ChevronRight size={16} aria-hidden="true" />
                  </button>
                </div>
                <div className="ex-month-grid">
                  {MONTHS_PT.map((short, idx) => {
                    const monthNum = idx + 1;
                    const active = ym.year === pickerYear && ym.month === monthNum;
                    const current = today.getFullYear() === pickerYear && today.getMonth() + 1 === monthNum;
                    return (
                      <button
                        key={short}
                        type="button"
                        className={`ex-month-cell${active ? ' active' : ''}${current ? ' current' : ''}`}
                        onClick={() => {
                          goToMonth(pickerYear, monthNum);
                          setMonthPickerOpen(false);
                        }}
                        aria-label={`${MONTHS_FULL_PT[idx]} de ${pickerYear}`}
                        aria-pressed={active}
                      >
                        {short}
                      </button>
                    );
                  })}
                </div>
                <button
                  type="button"
                  className="ex-month-today"
                  onClick={() => {
                    const d = new Date();
                    goToMonth(d.getFullYear(), d.getMonth() + 1);
                    setMonthPickerOpen(false);
                  }}
                >
                  Ir para o mês atual
                </button>
              </div>
            )}
          </div>
          <button type="button" className="ex-month-arrow" aria-label="Próximo mês" onClick={() => goMonth(1)}>
            <ChevronRight size={18} aria-hidden="true" />
          </button>
        </div>
        <div className="ex-month-actions">
        <div className="ex-account-pick" ref={accountPickerRef}>
          <button
            type="button"
            className="ex-account-trigger"
            onClick={() => {
              setAccountPickerOpen((o) => !o);
              setAccountQuery('');
              setMonthPickerOpen(false);
              setMoreOpen(false);
            }}
            aria-haspopup="listbox"
            aria-expanded={accountPickerOpen}
            disabled={personalAccounts.length === 0}
            aria-label="Escolher conta padrão dos lançamentos"
          >
            <span className="ex-account-ico" aria-hidden="true"><Wallet size={15} /></span>
            <span className="ex-account-trigger-text">
              <span className="ex-account-pick-label">Conta padrão</span>
              <span className="ex-account-current">{selectedAccount ? selectedAccount.name : 'Sem conta'}</span>
            </span>
            <ChevronDown size={15} aria-hidden="true" />
          </button>
          {accountPickerOpen && (
            <div className="ex-account-menu" role="listbox" aria-label="Contas disponíveis">
              {personalAccounts.length > 4 && (
                <input
                  className="ex-account-search"
                  type="search"
                  value={accountQuery}
                  onChange={(e) => setAccountQuery(e.target.value)}
                  placeholder="Buscar conta…"
                  aria-label="Buscar conta"
                  autoFocus
                />
              )}
              <div className="ex-account-options">
                {filteredAccounts.length === 0 ? (
                  <div className="ex-account-empty">
                    {personalAccounts.length === 0 ? 'Nenhuma conta pessoal cadastrada.' : 'Nenhuma conta encontrada.'}
                  </div>
                ) : filteredAccounts.map((a) => {
                  const active = a.id === quickAccountId;
                  return (
                    <button
                      key={a.id}
                      type="button"
                      role="option"
                      aria-selected={active}
                      className={`ex-account-option${active ? ' active' : ''}`}
                      onClick={() => {
                        selectQuickAccount(a.id);
                        setAccountPickerOpen(false);
                      }}
                    >
                      <span className="ex-account-ico" aria-hidden="true"><Wallet size={14} /></span>
                      <span className="ex-account-opt-main">
                        <span className="ex-account-opt-name">{a.name}</span>
                        <span className="ex-account-opt-sub">
                          {ACCOUNT_KIND_LABEL[a.kind] ?? a.kind}{a.institution ? ` · ${a.institution}` : ''}
                        </span>
                      </span>
                      {active && <Check size={15} aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
              {personalAccounts.length === 0 && (
                <div className="ex-account-empty">Contas de propfirm não entram aqui — cadastre uma conta pessoal em Contas.</div>
              )}
            </div>
          )}
        </div>
        <div className="ex-more-menu" ref={moreRef}>
          <button
            type="button"
            className="ex-more-trigger"
            onClick={() => {
              setMoreOpen((o) => !o);
              setAccountPickerOpen(false);
              setMonthPickerOpen(false);
            }}
            aria-haspopup="menu"
            aria-expanded={moreOpen}
            aria-label="Mais ações"
            title="Mais ações"
          >
            <MoreHorizontal size={18} aria-hidden="true" />
          </button>
          {moreOpen && (
            <div className="ex-more-pop" role="menu" aria-label="Mais ações">
              <button
                type="button"
                role="menuitem"
                className="ex-more-item"
                onClick={() => { setMoreOpen(false); startAdd(); }}
              >
                <Plus size={15} aria-hidden="true" /> Novo lançamento completo
              </button>
              <button
                type="button"
                role="menuitem"
                className="ex-more-item"
                onClick={() => { setMoreOpen(false); setShowTransfer(true); }}
              >
                <ArrowLeftRight size={15} aria-hidden="true" /> Transferir entre contas
              </button>
              <button
                type="button"
                role="menuitem"
                className="ex-more-item"
                onClick={() => { setMoreOpen(false); importFileRef.current?.click(); }}
              >
                <Upload size={15} aria-hidden="true" /> Importar extrato/PDF/foto
              </button>
            </div>
          )}
        </div>
        </div>
      </div>

      {/* Resumo do mês */}
      <div className="ex-hero">
        <div className="ex-summary">
          <div className="ex-sum-card ex-sum-in">
            <span className="ex-sum-ico"><TrendingUp size={16} /></span>
            <span className="ex-sum-label">Receitas</span>
            <span className="ex-sum-value">{fmtMoney(fc.income, currency)}</span>
            <span className="ex-sum-sub">{gains.filter((g) => PERSONAL_INCOME_KINDS.has(g.kind)).reduce((s, g) => s + g.count, 0)} lançamento(s)</span>
          </div>
          <div className="ex-sum-card ex-sum-out">
            <span className="ex-sum-ico"><TrendingDown size={16} /></span>
            <span className="ex-sum-label">Despesas</span>
            <span className="ex-sum-value">{fmtMoney(fc.expenses, currency)}</span>
            <span className="ex-sum-sub">{groups.reduce((s, g) => s + g.count, 0)} despesa(s)</span>
          </div>
          <div className={`ex-sum-card ${fc.freeCash >= 0 ? 'ex-sum-in' : 'ex-sum-out'}`}>
            <span className="ex-sum-ico"><Wallet size={16} /></span>
            <span className="ex-sum-label">Saldo do mês</span>
            <span className="ex-sum-value">{fmtMoney(fc.freeCash, currency)}</span>
            <span className="ex-sum-sub">entrou − gastou</span>
          </div>
        </div>
        {budgetTotals.budget > 0 && (
          <div className={`ex-budget-total${budgetTotals.over ? ' over' : ''}`}>
            <div className="ex-budget-total-top">
              <span>Orçamento do mês</span>
              <span>{fmtMoney(budgetTotals.spent, currency)} / {fmtMoney(budgetTotals.budget, currency)} · {budgetTotals.pct}%</span>
            </div>
            <div className="ex-bar-wrap"><span className="ex-bar" style={{ width: `${Math.min(100, budgetTotals.pct)}%` }} /></div>
          </div>
        )}
      </div>

      {/* Lançamento rápido (≤3 toques) */}
      {onAdd && (
        <QuickAddExpense
          categories={cats}
          accounts={personalAccounts}
          currency={currency}
          accountId={quickAccountId}
          onAccountChange={selectQuickAccount}
          onAdd={(p) => onAdd({ kind: p.kind, accountId: p.accountId, amount: p.amount, category: p.category, date: p.date, note: p.note })}
        />
      )}

      <input
        ref={importFileRef} type="file" accept=".ofx,.csv,.txt,.qif,.pdf,image/*" style={{ display: 'none' }}
        onChange={(e) => { handleImportFile(e.target.files?.[0]); e.target.value = ''; }} aria-label="Importar extrato OFX ou CSV"
      />
      {importError && <div className="ex-hint" role="alert">⚠️ {importError}</div>}
      {ocrBusy && <div className="ex-hint ex-ocr-busy" role="status">🔎 {ocrBusy} <span className="ex-hint">(roda no seu aparelho)</span></div>}

      {importMapping && (
        <div className="ex-section" role="dialog" aria-label="Mapear colunas do extrato">
          <div className="ex-section-title">Mapear colunas ({importMapping.headers.length} colunas)</div>
          <div className="ex-hint">Não identifiquei data/valor/descrição. Escolha as colunas:</div>
          <div className="ex-form-row">
            <label className="ex-field"><span>Data</span>
              <select className="ex-input" value={mapCols.date} onChange={(e) => setMapCols((m) => ({ ...m, date: Number(e.target.value) }))} aria-label="Coluna de data">
                {importMapping.headers.map((h, i) => (<option key={`d${i}`} value={i}>{i}: {h || '(vazia)'}</option>))}
              </select>
            </label>
            <label className="ex-field"><span>Descrição</span>
              <select className="ex-input" value={mapCols.desc} onChange={(e) => setMapCols((m) => ({ ...m, desc: Number(e.target.value) }))} aria-label="Coluna de descrição">
                {importMapping.headers.map((h, i) => (<option key={`s${i}`} value={i}>{i}: {h || '(vazia)'}</option>))}
              </select>
            </label>
            <label className="ex-field"><span>Valor</span>
              <select className="ex-input" value={mapCols.amount} onChange={(e) => setMapCols((m) => ({ ...m, amount: Number(e.target.value) }))} aria-label="Coluna de valor">
                {importMapping.headers.map((h, i) => (<option key={`a${i}`} value={i}>{i}: {h || '(vazia)'}</option>))}
              </select>
            </label>
          </div>
          <div className="ex-form-row">
            <button className="ex-btn" onClick={applyMapping}>Aplicar mapeamento</button>
            <button className="ex-btn ex-btn-ghost" onClick={() => setImportMapping(null)}>Cancelar</button>
          </div>
        </div>
      )}

      {importPreview && (
        <div className="ex-section" role="dialog" aria-label="Prévia da importação">
          <div className="ex-section-title">
            Prévia — {importPreview.entries.length} lançamentos
            {importPreview.skipped > 0 && ` (${importPreview.skipped} duplicatas puladas)`}
          </div>
          {pdfState && (
            <div className={`ex-recon${pdfState.reconcile.checks.length === 0 ? '' : pdfState.reconcile.ok ? ' ok' : ' fail'}`} role="status">
              <div className="ex-recon-head">
                <span>Conferência do documento</span>
                <span className="ex-recon-bank">
                  banco:
                  <select className="ex-input ex-recon-select" value={pdfState.profileId} onChange={(e) => runPdf(pdfState.lines, e.target.value)} aria-label="Perfil do banco">
                    {bankProfiles.map((p) => (<option key={p.id} value={p.id}>{p.name}</option>))}
                  </select>
                </span>
              </div>
              {ocrUsed && (
                <div className="ex-hint">📷 Lido por OCR (foto) — é uma leitura automática, então <b>revise os lançamentos</b> antes de confirmar.</div>
              )}
              {pdfState.reconcile.checks.length === 0 ? (
                <div className="ex-hint">O documento não trouxe totais/saldos para conferir — revise os lançamentos abaixo.</div>
              ) : (
                <>
                  {pdfState.reconcile.checks.map((c) => (
                    <div key={c.label} className="ex-recon-row">
                      <span className={`ex-recon-ic ${c.ok ? 'ex-pos-t' : 'ex-neg-t'}`}>{c.ok ? '✓' : '⚠'}</span>
                      <span className="ex-recon-label">{c.label}</span>
                      <span className="ex-recon-val">documento {fmtMoney(c.expected, importCurrency)} · lido {fmtMoney(c.actual, importCurrency)}</span>
                    </div>
                  ))}
                  <div className={`ex-recon-note ${pdfState.reconcile.ok ? 'ex-pos-t' : 'ex-neg-t'}`}>
                    {pdfState.reconcile.ok ? 'Tudo confere com o documento.' : 'Algo não fecha — confira as linhas em destaque.'}
                  </div>
                </>
              )}
            </div>
          )}
          <div className="ex-form-row">
            <label className="ex-field"><span>Conta do extrato</span>
              <select className="ex-input" value={importAccountId} onChange={(e) => setImportAccountId(e.target.value)} aria-label="Conta do extrato">
                <option value="">—</option>
                {personalAccounts.map((a) => (<option key={a.id} value={a.id}>{a.name}</option>))}
              </select>
            </label>
            <label className="ex-field"><span>Moeda do extrato</span>
              <select className="ex-input" value={importCurrency} onChange={(e) => setImportCurrency(e.target.value)} aria-label="Moeda do extrato">
                <option value="USD">USD</option>
                <option value="BRL">BRL (converte pela taxa)</option>
              </select>
            </label>
          </div>
          {importPreview.errors.length > 0 && (
            <div className="ex-hint" role="alert">{importPreview.errors.slice(0, 3).join(' · ')}</div>
          )}
          <div className="ex-import-list">
            {importPreview.entries.map((en) => (
              <div key={en.key} className="ex-import-row">
                <span className="ex-import-date">{en.date.slice(0, 10)}</span>
                <span className="ex-import-desc" title={en.description}>{en.description.slice(0, 28)}</span>
                <span className={`ex-import-amt ${en.amount >= 0 ? 'ex-pos-t' : 'ex-neg-t'}`}>{fmtMoney(en.amount, importCurrency)}</span>
                <select
                  className="ex-input ex-import-cat" value={en.categoryId ?? ''}
                  onChange={(e) => setImportPreview((p) => {
                    if (!p) return p;
                    const categoryId: string | null = e.target.value || null;
                    return {
                      ...p,
                      entries: p.entries.map((x) => (x.key === en.key ? { ...x, categoryId } : x)),
                    };
                  })}
                  aria-label={`Categoria de ${en.description.slice(0, 20)}`}
                >
                  <option value="">Auto</option>
                  {cats.map((c) => (<option key={c.id} value={c.id}>{c.name}</option>))}
                </select>
              </div>
            ))}
          </div>
          <div className="ex-hint">{importPreview.entries.length} lançamento(s) revisáveis — todos serão importados.</div>
          <div className="ex-form-row">
            <button
              className="ex-btn"
              disabled={importPreview.entries.length === 0 || !importAccountId}
              onClick={() => {
                if (!importPreview) return;
                try { localStorage.setItem('expense:import-account', importAccountId); } catch { /* noop */ }
                const learn = correctionsToLearn(importPreview.entries);
                const kw = pdfState && pdfState.profileId !== pdfState.detectedProfileId ? guessBankKeyword(pdfState.lines) : null;
                const learnBank = kw && pdfState ? { keyword: kw, profileId: pdfState.profileId } : null;
                onImportBatch?.(importPreview.entries.map((en) => ({
                  date: en.date,
                  amount: en.amount,
                  description: en.description,
                  kind: en.amount >= 0 ? 'income' : 'expense',
                  categoryId: en.categoryId ?? en.suggestedCategory ?? null,
                  externalId: en.fitid,
                })), { accountId: importAccountId, currency: importCurrency, learn, learnBank });
                setImportPreview(null);
                setPdfState(null);
                setOcrUsed(false);
              }}
            >
              Confirmar importação ({importPreview.entries.length})
            </button>
            <button className="ex-btn ex-btn-ghost" onClick={() => { setImportPreview(null); setPdfState(null); setOcrUsed(false); }}>Cancelar</button>
          </div>
          {!importAccountId && <div className="ex-hint" role="alert">Escolha a conta do extrato.</div>}
        </div>
      )}

      {undo && (
        <div className="ex-undo" role="status">
          Transação excluída.
          <button className="ex-btn ex-btn-sm" onClick={() => { onRestore?.(undo.tx); setUndo(null); }}>Desfazer</button>
        </div>
      )}

      {seriesDialog && (
        <div className="ex-overlay" onClick={() => setSeriesDialog(null)}>
          <div className="ex-sheet ex-sheet-sm" role="dialog" aria-modal="true" aria-label="Parcelas" onClick={(e) => e.stopPropagation()}>
            <div className="ex-sheet-head">
              <span className="ex-sheet-title">{seriesDialog.mode === 'edit' ? 'Editar parcelas' : 'Excluir parcelas'}</span>
              <button className="ex-mini" onClick={() => setSeriesDialog(null)} aria-label="Fechar">✕</button>
            </div>
            <div className="ex-form">
              <div className="ex-hint">
                {seriesDialog.tx.installments.n}/{seriesDialog.tx.installments.of} · esta compra tem {seriesDialog.tx.installments.of} parcelas.
                {seriesDialog.mode === 'edit' ? ' Aplicar em:' : ' Excluir:'}
              </div>
              <div className="ex-form-row">
                <button
                  className="ex-btn ex-btn-ghost"
                  onClick={() => {
                    const d = seriesDialog;
                    if (d.mode === 'edit') onUpdate?.(d.tx.id, d.patch);
                    else handleDelete(d.tx);
                    setSeriesDialog(null);
                  }}
                >
                  Só esta parcela
                </button>
                <button
                  className="ex-btn ex-btn-primary"
                  onClick={() => {
                    const d = seriesDialog;
                    if (d.mode === 'edit') onUpdateSeries?.(d.groupId, d.patch ?? {}, d.fromN);
                    else onDeleteSeries?.(d.groupId, d.fromN);
                    setSeriesDialog(null);
                  }}
                >
                  Esta e as futuras ({seriesDialog.tx.installments.of - seriesDialog.tx.installments.n + 1}x)
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Recorrentes pendentes */}
      {due.length > 0 && (
        <div className="ex-recur ex-secondary" role="note">
          <span className="ex-recur-title">{due.length} recorrente(s) pendente(s) em {MONTHS_PT[ym.month - 1]}</span>
          {due.map((t) => (
            <div key={t.id} className="ex-recur-row">
              <span>{catById.get(categoryOf(t, cats) ?? 'outros')?.name} • {fmtMoney(Math.abs(t.amount), currency)}</span>
              <button className="ex-btn ex-btn-sm" onClick={() => onGenerate?.(t.id, key)}>Gerar</button>
            </div>
          ))}
        </div>
      )}

      {candidates.length > 0 && (
        <details className="ex-section ex-secondary ex-more-inline">
          <summary>Pode ser recorrente? ({candidates.length})</summary>
          {candidates.map((c) => (
            <div key={`${c.categoryId}-${c.amount}`} className="ex-recur-row">
              <span>{catById.get(c.categoryId)?.name ?? c.categoryId} • {fmtMoney(c.amount, currency)} • {c.count} meses</span>
              <button className="ex-btn ex-btn-sm" onClick={() => onMakeRecurring?.(c.sampleId, c.day)}>Tornar recorrente</button>
            </div>
          ))}
        </details>
      )}

      {/* Contas em aberto (lançamentos marcados como não pagos/recebidos) */}
      {bills.length > 0 && (
        <div className="ex-section ex-secondary ex-pending-section" role="region" aria-label="Contas em aberto">
          <div className="ex-section-head">
            <span className="ex-list-title-wrap">
              <span className="ex-section-title">Contas em aberto</span>
              <span className="ex-count">{bills.length}</span>
            </span>
            <span className="ex-bills-sum">
              {billSummary.payable > 0 && <span className="ex-neg-t">a pagar {fmtMoney(billSummary.payable, currency)}</span>}
              {billSummary.receivable > 0 && <span className="ex-pos-t">a receber {fmtMoney(billSummary.receivable, currency)}</span>}
              {billSummary.overdue > 0 && <span className="ex-badge-late">{billSummary.overdue} atrasada(s)</span>}
            </span>
          </div>
          <p className="ex-pending-hint">
            Vêm dos lançamentos marcados como “não pago/recebido” (ou parcelas). Ao tocar em
            Pagar/Receber, o lançamento é quitado, sai desta lista e continua aparecendo na
            lista de lançamentos abaixo com o status atualizado. Os totais do mês não mudam
            porque a despesa/receita já estava contada.
          </p>
          {bills.slice(0, 4).map(renderBill)}
          {bills.length > 4 && (
            <details className="ex-more-inline">
              <summary>Ver todas ({bills.length})</summary>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
                {bills.slice(4).map(renderBill)}
              </div>
            </details>
          )}
        </div>
      )}

      {/* Extrato do mês — busca e filtros integrados à seção, lista por dia (Mobills) */}
      <div className="ex-section ex-list ex-ledger">
        <div className="ex-section-head ex-list-head">
          <div className="ex-list-title-wrap">
            <span className="ex-section-title">Lançamentos</span>
            <span className="ex-count">{monthTxs.length} no mês</span>
          </div>
          <div className="ex-list-tools">
            <label className="ex-list-search">
              <Search size={14} aria-hidden="true" />
              <input
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Buscar lançamento…"
                aria-label="Buscar lançamento por nota ou categoria"
              />
              {q && (
                <button type="button" className="ex-search-clear" onClick={() => setQ('')} aria-label="Limpar busca">×</button>
              )}
            </label>
            <button
              type="button"
              className={`ex-filter-btn${showAdv || activeFilterCount > 0 ? ' active' : ''}`}
              aria-label="Filtros"
              title="Filtros"
              aria-pressed={showAdv}
              onClick={() => setShowAdv((s) => !s)}
            >
              <SlidersHorizontal size={15} aria-hidden="true" />
              {activeFilterCount > 0 && <span className="ex-filter-badge">{activeFilterCount}</span>}
            </button>
          </div>
        </div>

        {showAdv && (
          <div className="ex-adv ex-adv-inline">
            <label className="ex-field"><span>Categoria</span>
              <select className="ex-input" value={catFilter} onChange={(e) => setCatFilter(e.target.value)} aria-label="Filtrar por categoria">
                <option value="">Todas</option>
                {cats.map((c) => (<option key={c.id} value={c.id}>{c.name}</option>))}
              </select>
            </label>
            <label className="ex-field"><span>Conta</span>
              <select className="ex-input" value={adv.accountId} onChange={(e) => setAdv((s) => ({ ...s, accountId: e.target.value }))} aria-label="Filtrar por conta">
                <option value="">Todas</option>
                {personalAccounts.map((a) => (<option key={a.id} value={a.id}>{a.name}</option>))}
              </select>
            </label>
            <label className="ex-field"><span>Cartão</span>
              <select className="ex-input" value={adv.cardId} onChange={(e) => setAdv((s) => ({ ...s, cardId: e.target.value }))} aria-label="Filtrar por cartão">
                <option value="">Todos</option>
                {cards.map((c) => (<option key={c.id} value={c.id}>{c.name}</option>))}
              </select>
            </label>
            <label className="ex-field"><span>Status</span>
              <select className="ex-input" value={adv.status} onChange={(e) => setAdv((s) => ({ ...s, status: e.target.value }))} aria-label="Filtrar por status">
                <option value="all">Tudo</option>
                <option value="paid">Pago/recebido</option>
                <option value="pending">Pendente</option>
              </select>
            </label>
            <label className="ex-field"><span>Valor mín.</span>
              <input className="ex-input" type="number" min="0" step="0.01" value={adv.min} onChange={(e) => setAdv((s) => ({ ...s, min: e.target.value }))} placeholder="0" aria-label="Valor mínimo" />
            </label>
            <label className="ex-field"><span>Valor máx.</span>
              <input className="ex-input" type="number" min="0" step="0.01" value={adv.max} onChange={(e) => setAdv((s) => ({ ...s, max: e.target.value }))} placeholder="—" aria-label="Valor máximo" />
            </label>
            <label className="ex-field"><span>Tag</span>
              <input className="ex-input" type="text" value={adv.tag} onChange={(e) => setAdv((s) => ({ ...s, tag: e.target.value }))} placeholder="viagem" aria-label="Filtrar por tag" />
            </label>
          </div>
        )}

        {hasFilter && (
          <div className="ex-results-head">
            <span className="ex-results-count">{monthTxs.length} resultado(s)</span>
            <button className="ex-btn ex-btn-ghost ex-btn-sm" onClick={clearFilters}>Limpar filtros</button>
          </div>
        )}

        {monthTxs.length === 0 ? (
          <div className="ex-empty" role="status">
            {hasFilter ? 'Nenhum lançamento encontrado com esses filtros.' : 'Nenhum lançamento neste mês.'}
          </div>
        ) : (
          dayGroups.map((d) => (
            <div key={d.day} className="ex-daygroup">
              <div className="ex-day-head">
                <span className="ex-day-date">{dateLabel(d.day)}</span>
                <span className={`ex-day-total${Math.abs(d.total) < 0.005 ? '' : d.total > 0 ? ' ex-pos-t' : ' ex-neg-t'}`}>{fmtMoney(d.total, currency)}</span>
              </div>
              <div className="ex-day-items">
                {d.items.map((t) => {
                  const isTransfer = t.kind === 'transfer';
                  const income = Object.prototype.hasOwnProperty.call(INCOME_META, t.kind);
                  const incomeMeta = income ? INCOME_META[t.kind] : { label: 'Transferência', icon: 'Wallet', color: 'gray' };
                  const c = catById.get(categoryOf(t, cats) ?? 'outros') ?? { name: 'Lançamento', icon: 'Tag', color: 'gray' };
                  const title = t.note || t.merchant || (income ? incomeMeta.label : isTransfer ? 'Transferência' : c.name);
                  const parts = [];
                  if (income) parts.push(incomeMeta.label);
                  else if (isTransfer) parts.push('Transferência');
                  else if (title !== c.name) parts.push(c.name);
                  if (t.merchant && title !== t.merchant) parts.push(t.merchant);
                  const acct = accounts.find((a) => a.id === t.accountId)?.name;
                  if (acct && !parts.includes(acct)) parts.push(acct);
                  if (t.card && !parts.includes(t.card)) parts.push(t.card);
                  if (t.installments) parts.push(`${t.installments.n}/${t.installments.of}`);
                  if (t.tags?.length) parts.push(t.tags.join(', '));
                  const display = income || isTransfer ? incomeMeta : c;
                  return (
                    <TxRow
                      key={t.id}
                      t={t}
                      currency={currency}
                      title={title}
                      subtitle={parts.join(' · ')}
                      icon={display.icon}
                      color={display.color}
                      onEdit={() => startEdit(t)}
                      onPay={t.paid === false && onUpdate && !isTransfer ? () => onUpdate(t.id, { paid: true }) : null}
                    />
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>

      {/* Folha de lançamento (novo/editar) */}
      {showForm && (
        <div className="ex-overlay" onClick={() => { setShowForm(false); setEditingId(null); }}>
          <div className="ex-sheet" role="dialog" aria-modal="true" aria-label={editingId ? 'Editar lançamento' : 'Novo lançamento'} onClick={(e) => e.stopPropagation()}>
            <div className="ex-sheet-head">
              <span className="ex-sheet-title"><Receipt size={16} /> {editingId ? 'Editar lançamento' : 'Novo lançamento'}</span>
              <button className="ex-mini" onClick={() => { setShowForm(false); setEditingId(null); }} aria-label="Fechar">✕</button>
            </div>
            <div className="ex-form">
              <div className="ex-typefilter" role="group" aria-label="Tipo de lançamento">
                {[['expense', 'Gasto'], ['income', 'Ganho']].map(([v, l]) => (
                  <button type="button" key={v} className={`ex-chip${form.type === v ? ' active' : ''}`} onClick={() => setF('type', v)}>{l}</button>
                ))}
              </div>
              <div className="ex-form-row">
                {form.type === 'expense' ? (
                  <label className="ex-field"><span>Categoria / subcategoria</span>
                    <select className="ex-input" value={form.category} onChange={(e) => setF('category', e.target.value)} aria-label="Categoria">
                      {cats.filter((c) => !c.parent).map((p) => {
                        const subs = subcategoriesOf(cats, p.id);
                        if (subs.length === 0) return <option key={p.id} value={p.id}>{p.name}</option>;
                        return (
                          <optgroup key={p.id} label={p.name}>
                            <option value={p.id}>{p.name}</option>
                            {subs.map((s) => (<option key={s.id} value={s.id}>{`↳ ${s.name}`}</option>))}
                          </optgroup>
                        );
                      })}
                    </select>
                  </label>
                ) : (
                  <label className="ex-field"><span>Tipo de ganho</span>
                    <select className="ex-input" value="income" disabled aria-label="Tipo de ganho">
                      <option value="income">Ganho (salário/outros)</option>
                    </select>
                  </label>
                )}
                <label className="ex-field"><span>Conta</span>
                  <select className="ex-input" value={form.accountId} onChange={(e) => setF('accountId', e.target.value)} aria-label="Conta">
                    <option value="">—</option>
                    {personalAccounts.map((a) => (<option key={a.id} value={a.id}>{a.name}</option>))}
                  </select>
                </label>
              </div>
              <div className="ex-form-row">
                <label className="ex-field"><span>Valor {parseAmount(form.amount) != null && form.amount.trim() !== '' ? `= ${fmtMoney(parseAmount(form.amount) as number, currency)}` : '(aceita 1.234,56 ou 12*3)'}</span>
                  <input className="ex-input" type="text" inputMode="decimal" value={form.amount} onChange={(e) => setF('amount', e.target.value)} placeholder="0,00" aria-label="Valor" />
                </label>
                <label className="ex-field"><span>Data</span>
                  <input className="ex-input" type="datetime-local" value={form.date} onChange={(e) => setF('date', e.target.value)} aria-label="Data" />
                </label>
              </div>
              <label className="ex-field"><span>Nota</span>
                <input className="ex-input" type="text" value={form.note} onChange={(e) => setF('note', e.target.value)} placeholder="Ex.: aluguel" aria-label="Nota" />
              </label>
              <label className="ex-check">
                <input type="checkbox" checked={form.paid} onChange={(e) => setF('paid', e.target.checked)} />
                {form.type === 'expense' ? 'Já pago' : 'Já recebido'}
              </label>
              {!form.paid && (
                <label className="ex-field"><span>Vencimento</span>
                  <input className="ex-input" type="date" value={form.dueDate} onChange={(e) => setF('dueDate', e.target.value)} aria-label="Vencimento" />
                </label>
              )}

              <details className="ex-form-more">
                <summary>Mais opções (estabelecimento, cartão, parcelas, recorrência, anexo)</summary>
                <div className="ex-form-more-body">
                  <div className="ex-form-row">
                    <label className="ex-field"><span>Estabelecimento</span>
                      <input className="ex-input" type="text" value={form.merchant} onChange={(e) => setF('merchant', e.target.value)} placeholder="Ex.: iFood, Uber" aria-label="Estabelecimento" />
                    </label>
                    <label className="ex-field"><span>Tags</span>
                      <input className="ex-input" type="text" value={form.tags} onChange={(e) => setF('tags', e.target.value)} placeholder="viagem, trabalho (vírgula)" aria-label="Tags" />
                    </label>
                  </div>
                  <label className="ex-field"><span>Cartão (fatura)</span>
                    {cards.length > 0 ? (
                      <select
                        className="ex-input"
                        value={form.cardId || ''}
                        onChange={(e) => {
                          const c = cards.find((x) => x.id === e.target.value);
                          setForm((p) => ({ ...p, cardId: c?.id ?? '', card: c?.name ?? '' }));
                        }}
                        aria-label="Cartão"
                      >
                        <option value="">Sem cartão</option>
                        {cards.map((c) => (
                          <option key={c.id} value={c.id}>{c.name}{c.closingDay ? ` · fecha ${c.closingDay}` : ''}</option>
                        ))}
                      </select>
                    ) : (
                      <input className="ex-input" type="text" value={form.card} onChange={(e) => setF('card', e.target.value)} placeholder="Ex.: Nubank" aria-label="Cartão" />
                    )}
                  </label>
                  {form.type === 'expense' && !editingId && (
                    <label className="ex-field"><span>Parcelar em (2–48x)</span>
                      <input
                        className="ex-input" type="number" min="2" max="48" value={form.installmentCount}
                        onChange={(e) => setF('installmentCount', e.target.value)}
                        placeholder="À vista" aria-label="Número de parcelas"
                      />
                    </label>
                  )}
                  {!editingId && (
                    <>
                      <label className="ex-check"><input type="checkbox" checked={form.recur} onChange={(e) => setF('recur', e.target.checked)} /> Repetir todo mês no dia
                        <input className="ex-input ex-day" type="number" min={1} max={31} value={form.recurDay} onChange={(e) => setF('recurDay', e.target.value)} aria-label="Dia da recorrência" />
                      </label>
                      {form.recur && (
                        <label className="ex-field"><span>Frequência</span>
                          <select className="ex-input" value={form.recurEvery} onChange={(e) => setF('recurEvery', e.target.value)} aria-label="Intervalo da recorrência">
                            <option value={1}>Todo mês</option>
                            <option value={2}>A cada 2 meses</option>
                            <option value={3}>Trimestral</option>
                            <option value={6}>Semestral</option>
                            <option value={12}>Anual</option>
                          </select>
                        </label>
                      )}
                    </>
                  )}
                  <label className="ex-field"><span>Anexos (foto/recibo, máx 300KB)</span>
                    <input className="ex-input" type="file" accept="image/*,.pdf" onChange={(e) => { handleAttach(e.target.files?.[0]); e.target.value = ''; }} aria-label="Anexar comprovante" />
                  </label>
                  {attachError && <div className="ex-hint" role="alert">⚠️ {attachError}</div>}
                  {Object.keys(form.attachments ?? {}).length > 0 && (
                    <div className="ex-attach-list">
                      {Object.keys(form.attachments).map((name) => {
                        const dataUrl = form.attachments[name]?.dataUrl;
                        const isImg = typeof dataUrl === 'string' && dataUrl.startsWith('data:image');
                        return (
                          <div key={name} className="ex-attach-item">
                            {isImg ? <img className="ex-thumb" src={dataUrl} alt={name} /> : <span className="ex-attach-name">{name}</span>}
                            <button className="ex-btn ex-btn-sm ex-btn-ghost" onClick={() => removeAttach(name)} aria-label={`Remover ${name}`}>x</button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </details>

              <div className="ex-form-row">
                <button className="ex-btn ex-btn-primary" onClick={handleSave} disabled={!form.amount || !form.accountId}>{editingId ? 'Salvar' : 'Adicionar'}</button>
                <button className="ex-btn ex-btn-ghost" onClick={() => { setShowForm(false); setEditingId(null); }}>Cancelar</button>
                {editingTx && (
                  <button
                    className="ex-btn ex-btn-ghost ex-btn-danger"
                    onClick={() => {
                      const t = editingTx;
                      setShowForm(false);
                      setEditingId(null);
                      setForm(emptyForm());
                      requestDelete(t);
                    }}
                  >
                    Excluir
                  </button>
                )}
              </div>
              {personalAccounts.length === 0 && <div className="ex-hint">Crie uma conta (pessoal) para lançar.</div>}
            </div>
          </div>
        </div>
      )}

      {/* Transferência entre carteiras */}
      {showTransfer && (
        <div className="ex-overlay" onClick={() => setShowTransfer(false)}>
          <div className="ex-sheet" role="dialog" aria-modal="true" aria-label="Transferir entre carteiras" onClick={(e) => e.stopPropagation()}>
            <div className="ex-sheet-head">
              <span className="ex-sheet-title">Transferir</span>
              <button className="ex-mini" onClick={() => setShowTransfer(false)} aria-label="Fechar">✕</button>
            </div>
            <div className="ex-form">
              <div className="ex-form-row">
                <label className="ex-field"><span>De</span>
                  <select className="ex-input" value={transfer.from} onChange={(e) => setTransfer((t) => ({ ...t, from: e.target.value }))} aria-label="Conta de origem">
                    <option value="">—</option>
                    {personalAccounts.map((a) => (<option key={a.id} value={a.id}>{a.name}</option>))}
                  </select>
                </label>
                <label className="ex-field"><span>Para</span>
                  <select className="ex-input" value={transfer.to} onChange={(e) => setTransfer((t) => ({ ...t, to: e.target.value }))} aria-label="Conta de destino">
                    <option value="">—</option>
                    {personalAccounts.map((a) => (<option key={a.id} value={a.id}>{a.name}</option>))}
                  </select>
                </label>
              </div>
              <div className="ex-form-row">
                <label className="ex-field"><span>Valor</span>
                  <input className="ex-input" type="text" inputMode="decimal" value={transfer.amount} onChange={(e) => setTransfer((t) => ({ ...t, amount: e.target.value }))} placeholder="0,00" aria-label="Valor da transferência" />
                </label>
                <label className="ex-field"><span>Data</span>
                  <input className="ex-input" type="date" value={transfer.date} onChange={(e) => setTransfer((t) => ({ ...t, date: e.target.value }))} aria-label="Data da transferência" />
                </label>
              </div>
              <label className="ex-field"><span>Nota</span>
                <input className="ex-input" type="text" value={transfer.note} onChange={(e) => setTransfer((t) => ({ ...t, note: e.target.value }))} placeholder="Ex.: reserva" aria-label="Nota da transferência" />
              </label>
              {transfer.from && transfer.to && transfer.from === transfer.to && <div className="ex-hint" role="alert">Origem e destino iguais.</div>}
              <div className="ex-form-row">
                <button className="ex-btn ex-btn-primary" onClick={handleTransfer} disabled={!(parseAmount(transfer.amount) != null && (parseAmount(transfer.amount) as number) > 0) || !transfer.from || !transfer.to || transfer.from === transfer.to}>Transferir</button>
                <button className="ex-btn ex-btn-ghost" onClick={() => setShowTransfer(false)}>Cancelar</button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

interface TxRowProps {
  t: Transaction;
  currency: string;
  title: string;
  subtitle?: string;
  icon?: string;
  color?: string;
  onEdit?: (() => void) | null;
  onPay?: (() => void) | null;
}

function TxRow({ t, currency, title, subtitle = '', icon = 'Tag', color = 'gray', onEdit = null, onPay = null }: TxRowProps) {
  const files = Object.keys(t.attachments ?? {}).length;
  const pending = t.paid === false;
  const Cmp = ICONS[icon] ?? Tag;
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onEdit?.();
    }
  };
  return (
    <div
      className="ex-item"
      role="button"
      tabIndex={0}
      onClick={() => onEdit?.()}
      onKeyDown={onKeyDown}
      aria-label={`${title} ${fmtMoney(t.amount, currency)}`}
    >
      <span className="ex-item-ico" style={{ color: COLORS[color] ?? COLORS.gray, borderColor: COLORS[color] ?? COLORS.gray }}>
        <Cmp size={16} strokeWidth={2} />
      </span>
      <div className="ex-item-main">
        <div className="ex-item-cat">
          {title}
          {pending && <span className="ex-badge ex-badge-pending">pendente</span>}
          {files > 0 && <span className="ex-badge">📎 {files}</span>}
        </div>
        {subtitle && <div className="ex-item-note">{subtitle}</div>}
      </div>
      <div className="ex-item-right">
        <div className={`ex-item-amount ${t.amount >= 0 ? 'ex-pos-t' : ''}`}>{fmtMoney(t.amount, currency)}</div>
        {pending && onPay && (
          <button
            className="ex-btn ex-btn-sm ex-btn-primary"
            onClick={(e) => { e.stopPropagation(); onPay(); }}
            onKeyDown={(e) => e.stopPropagation()}
            aria-label={t.kind === 'expense' ? 'Marcar como pago' : 'Marcar como recebido'}
          >
            {t.kind === 'expense' ? 'Pagar' : 'Receber'}
          </button>
        )}
      </div>
    </div>
  );
}

const EX_CSS = `
.ex-root { display: flex; flex-direction: column; gap: 16px; }
.ex-screen-reader { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0,0,0,0); }
.ex-loading { gap: 8px; }
.ex-skeleton { height: 14px; border-radius: 8px; background: rgba(255,255,255,0.06); animation: ex-pulse 1.4s ease-in-out infinite; }
.ex-summary { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
.ex-sum-card { border-radius: 16px; padding: 14px; border: 1px solid rgba(255,255,255,0.08); display: flex; flex-direction: column; gap: 4px; }
.ex-sum-in { background: linear-gradient(180deg, #1a3a2b 0%, #142428 100%); border-color: rgba(46,204,113,0.25); }
.ex-sum-out { background: linear-gradient(180deg, #3a1a1a 0%, #241414 100%); border-color: rgba(231,76,60,0.25); }
.ex-sum-label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.5px; color: var(--muted, #a1a7b3); }
.ex-sum-value { font-size: 22px; font-weight: 800; font-variant-numeric: tabular-nums; }
.ex-sum-in .ex-sum-value { color: var(--green, #2ecc71); }
.ex-sum-out .ex-sum-value { color: var(--red, #e74c3c); }
.ex-toolbar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.ex-monthnav { display: flex; gap: 6px; align-items: center; }
.ex-month { font-size: 13px; font-weight: 700; min-width: 76px; text-align: center; font-variant-numeric: tabular-nums; }
.ex-typefilter { display: flex; gap: 6px; }
.ex-chip { padding: 8px 14px; border-radius: 999px; background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.08); color: var(--muted, #a1a7b3); font-size: 12px; font-weight: 600; cursor: pointer; min-height: 42px; }
.ex-chip.active { background: rgba(124,92,255,0.14); border-color: rgba(124,92,255,0.4); color: var(--text, #e7eaf0); }
.ex-section { background: rgba(255,255,255,0.02); border: 1px solid rgba(255,255,255,0.07); border-radius: 14px; padding: 14px; display: flex; flex-direction: column; gap: 10px; }
.ex-section-title { font-size: 12px; font-weight: 700; color: var(--muted, #a1a7b3); text-transform: uppercase; letter-spacing: 0.5px; }
.ex-ico { width: 34px; min-width: 34px; height: 34px; display: inline-flex; align-items: center; justify-content: center; border-radius: 10px; border: 1px solid; background: rgba(255,255,255,0.03); }
.ex-group { display: flex; flex-direction: column; gap: 6px; }
.ex-group-head { display: flex; align-items: center; gap: 10px; }
.ex-group-name { font-size: 13px; font-weight: 700; flex: 1; }
.ex-group-sub { font-size: 11px; color: var(--muted, #a1a7b3); }
.ex-group-bal { font-size: 11px; color: var(--muted, #a1a7b3); font-variant-numeric: tabular-nums; margin-left: auto; margin-right: 10px; }
.ex-group-total { font-size: 13px; font-weight: 800; font-variant-numeric: tabular-nums; }
.ex-pos-t { color: var(--green, #2ecc71); }
.ex-neg-t { color: var(--red, #e74c3c); }
.ex-item { display: flex; justify-content: space-between; align-items: center; gap: 10px; background: rgba(255,255,255,0.02); border: 1px solid rgba(255,255,255,0.06); border-radius: 10px; padding: 10px 12px; }
.ex-item-main { min-width: 0; }
.ex-item-cat { font-size: 13px; font-weight: 600; }
.ex-item-note { font-size: 11px; color: var(--muted, #a1a7b3); }
.ex-item-right { text-align: right; display: flex; flex-direction: column; gap: 4px; align-items: flex-end; }
.ex-item-amount { font-size: 13px; font-weight: 700; color: var(--red, #e74c3c); font-variant-numeric: tabular-nums; }
.ex-item-amount.ex-pos-t { color: var(--green, #2ecc71); }
.ex-item-actions { display: flex; gap: 4px; }
.ex-mini { background: transparent; border: 1px solid rgba(255,255,255,0.1); border-radius: 8px; color: var(--muted, #a1a7b3); padding: 5px 7px; cursor: pointer; min-width: 34px; min-height: 34px; display: inline-flex; align-items: center; justify-content: center; }
.ex-mini-on { color: var(--green, #2ecc71); border-color: rgba(46,204,113,0.4); }
.ex-mini.ex-danger { color: var(--red, #e74c3c); border-color: rgba(231,76,60,0.3); }
.ex-form { background: rgba(255,255,255,0.02); border: 1px solid rgba(255,255,255,0.07); border-radius: 12px; padding: 14px; display: grid; gap: 10px; }
.ex-form-row { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.ex-field { display: grid; gap: 6px; font-size: 11px; color: var(--muted, #a1a7b3); }
.ex-input { background: #111623; border: 1px solid #273044; color: var(--text, #e7eaf0); padding: 9px 10px; border-radius: 10px; width: 100%; font-size: 13px; min-height: 42px; font-family: inherit; }
.ex-input:focus { outline: none; border-color: var(--brand, #7c5cff); }
.ex-day { width: 64px; }
.ex-check { display: flex; gap: 8px; align-items: center; font-size: 12px; color: var(--muted, #a1a7b3); }
.ex-check input[type="checkbox"] { width: 18px; height: 18px; }
.ex-btn { background: var(--brand, #7c5cff); color: white; border: none; padding: 10px 14px; border-radius: 10px; font-weight: 700; font-size: 13px; cursor: pointer; min-height: 42px; display: inline-flex; align-items: center; gap: 6px; }
.ex-btn:disabled { opacity: 0.5; cursor: not-allowed; }
.ex-btn-ghost { background: transparent; border: 1px solid #2a3246; color: var(--text, #e7eaf0); }
.ex-btn-sm { padding: 6px 12px; min-height: 36px; font-size: 12px; }
.ex-btn:hover:not(:disabled) { filter: brightness(1.08); }
.ex-hint { font-size: 11px; color: var(--muted, #a1a7b3); }
.ex-insight { font-size: 13px; font-weight: 700; padding: 10px 12px; border-radius: 10px; background: rgba(225,177,44,0.08); border: 1px solid rgba(225,177,44,0.25); }
.ex-compare { display: flex; flex-direction: column; gap: 6px; }
.ex-compare-row { display: flex; align-items: center; gap: 10px; font-size: 12px; }
.ex-compare-name { flex: 1; font-weight: 600; }
.ex-compare-vals { font-variant-numeric: tabular-nums; color: var(--muted, #a1a7b3); }
.ex-compare-delta { font-weight: 800; font-variant-numeric: tabular-nums; min-width: 56px; text-align: right; }
.ex-goal { display: flex; flex-direction: column; gap: 8px; margin-top: 4px; }
.ex-goal-label { font-size: 12px; font-weight: 700; }
.ex-attach-list { display: flex; flex-wrap: wrap; gap: 8px; }
.ex-attach-item { display: flex; align-items: center; gap: 6px; background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.08); border-radius: 8px; padding: 4px 6px; }
.ex-thumb { width: 56px; height: 56px; object-fit: cover; border-radius: 6px; }
.ex-thumb-sm { width: 34px; height: 34px; }
.ex-attach-name { font-size: 11px; max-width: 120px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ex-import-list { display: flex; flex-direction: column; gap: 6px; max-height: 320px; overflow-y: auto; }
.ex-import-row { display: grid; grid-template-columns: 86px 1fr auto minmax(130px, 170px); gap: 8px; align-items: center; font-size: 12px; }
.ex-import-date { color: var(--muted, #a1a7b3); font-variant-numeric: tabular-nums; }
.ex-import-desc { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ex-import-amt { font-weight: 700; font-variant-numeric: tabular-nums; text-align: right; }
/* Fase 1 — conferência do documento (PDF) */
.ex-recon { display: flex; flex-direction: column; gap: 6px; padding: 12px 14px; border-radius: 12px; background: rgba(255,255,255,0.02); border: 1px solid rgba(255,255,255,0.1); }
.ex-recon.ok { border-color: rgba(46,204,113,0.35); background: rgba(46,204,113,0.06); }
.ex-recon.fail { border-color: rgba(231,76,60,0.4); background: rgba(231,76,60,0.06); }
.ex-recon-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; font-size: 12px; font-weight: 800; }
.ex-recon-bank { display: inline-flex; align-items: center; gap: 6px; font-size: 11px; font-weight: 600; color: var(--muted, #a1a7b3); }
.ex-recon-select { min-height: 34px; padding: 5px 8px; font-size: 12px; width: auto; }
.ex-recon-row { display: flex; align-items: baseline; gap: 8px; font-size: 12px; }
.ex-recon-ic { font-weight: 800; }
.ex-recon-label { flex: 1; font-weight: 600; }
.ex-recon-val { color: var(--muted, #a1a7b3); font-variant-numeric: tabular-nums; }
.ex-recon-note { font-size: 12px; font-weight: 700; }
.ex-ocr-busy { display: inline-flex; align-items: center; gap: 6px; }
@media (max-width: 719px) { .ex-import-row { grid-template-columns: 76px 1fr auto; } .ex-import-cat { grid-column: 1 / -1; } }
.ex-undo { display: flex; gap: 10px; align-items: center; background: rgba(225,177,44,0.1); border: 1px solid rgba(225,177,44,0.3); border-radius: 10px; padding: 10px 12px; font-size: 12px; }
.ex-recur { background: rgba(52,152,219,0.08); border: 1px solid rgba(52,152,219,0.3); border-radius: 12px; padding: 12px; display: flex; flex-direction: column; gap: 8px; }
.ex-recur-title { font-size: 12px; font-weight: 700; }
.ex-recur-row { display: flex; justify-content: space-between; align-items: center; font-size: 12px; gap: 8px; }
.ex-budget { display: flex; gap: 10px; align-items: center; }
.ex-budget.over .ex-budget-pct { color: var(--red, #e74c3c); font-weight: 800; }
.ex-budget-main { flex: 1; display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.ex-budget-top { display: flex; justify-content: space-between; font-size: 12px; gap: 8px; font-variant-numeric: tabular-nums; }
.ex-bar-wrap { height: 8px; background: rgba(255,255,255,0.06); border-radius: 999px; overflow: hidden; }
.ex-bar { display: block; height: 100%; background: linear-gradient(90deg, var(--brand, #7c5cff), #a78bfa); border-radius: 999px; }
.ex-budget.over .ex-bar { background: linear-gradient(90deg, var(--red, #e74c3c), #ff7b6b); }
.ex-budget-pct { font-size: 12px; font-variant-numeric: tabular-nums; }
.ex-catlist { display: flex; flex-wrap: wrap; gap: 8px; }
.ex-catpill { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; padding: 4px 10px 4px 4px; border: 1px solid rgba(255,255,255,0.08); border-radius: 999px; }
.ex-form-inline { display: flex; gap: 8px; flex-wrap: wrap; }
.ex-form-inline .ex-input { flex: 1; min-width: 120px; }
.ex-adv { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; background: linear-gradient(180deg, #161b25 0%, #131825 100%); border: 1px solid #1a2232; border-radius: 14px; padding: 14px; }
.ex-adv .ex-field { font-size: 11px; }
.ex-sheet-sm { max-width: 460px; }
.ex-empty { padding: 24px; text-align: center; color: var(--muted, #a1a7b3); font-size: 13px; border: 1px dashed rgba(255,255,255,0.12); border-radius: 12px; }
.ex-pie { display: flex; justify-content: center; }
@media (max-width: 719px) { .ex-summary { grid-template-columns: 1fr; } .ex-sum-value { font-size: 19px; } .ex-form-row { grid-template-columns: 1fr; } }
@keyframes ex-pulse { 0%,100% { opacity: 0.5; } 50% { opacity: 1; } }

/* ── v2 polish: glass, espaçamento, botões e sheet (Mobills-like) ── */
.ex-root { gap: 14px; }
.ex-hero { display: flex; flex-direction: column; gap: 12px; background: linear-gradient(180deg, #161b25 0%, #131825 100%); border: 1px solid #1a2232; border-radius: 18px; padding: 16px; box-shadow: 0 8px 20px rgba(0,0,0,0.25); }
.ex-summary { gap: 12px; }
.ex-sum-card { border-radius: 14px; padding: 16px; }
.ex-budget-total { display: flex; flex-direction: column; gap: 6px; padding-top: 10px; border-top: 1px solid rgba(255,255,255,0.06); }
.ex-budget-total-top { display: flex; justify-content: space-between; gap: 8px; font-size: 12px; color: var(--muted, #a1a7b3); font-variant-numeric: tabular-nums; }
.ex-budget-total.over .ex-budget-total-top span:last-child { color: var(--red, #e74c3c); font-weight: 800; }
.ex-budget-total.over .ex-bar { background: linear-gradient(90deg, var(--red, #e74c3c), #ff7b6b); }

.ex-toolbar { gap: 8px; }
.ex-toolbar-spacer { flex: 1; }
/* Modo filtro: filtros primeiro, resultados logo abaixo; esconde o resumo do mês. */
.ex-root.ex-filtering .ex-hero { display: none; }
.ex-root.ex-filtering .ex-toolbar { order: -3; }
.ex-root.ex-filtering .ex-results-head { order: 0; }
.ex-root.ex-filtering .ex-list { order: 0; }
/* Layout da página de Lançamentos: a LISTA sobe (order 1) e as seções de apoio
   (contas a pagar, próximas, recorrentes) ficam abaixo (order 2). O resto fica no topo. */
.ex-ledger { order: 1; }
.ex-secondary { order: 2; }
/* Cards de resumo mais compactos — o foco é a tabela. */
.ex-hero { padding: 12px 14px; gap: 8px; }
.ex-sum-card { padding: 10px 12px; border-radius: 12px; }
.ex-sum-value { font-size: 18px; }
.ex-results-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.ex-results-head .ex-section-title { margin: 0; }
.ex-search { max-width: 240px; }
.ex-catfilter { max-width: 220px; }
@media (max-width: 900px) { .ex-search { flex: 1 1 160px; max-width: none; } .ex-catfilter { flex: 1 1 140px; max-width: none; } }

.ex-section { background: linear-gradient(180deg, #161b25 0%, #131825 100%); border: 1px solid #1a2232; border-radius: 16px; padding: 16px; gap: 12px; box-shadow: 0 8px 20px rgba(0,0,0,0.25); }

.ex-btn { border-radius: 12px; padding: 10px 16px; gap: 8px; transition: filter 120ms ease, background 120ms ease; }
.ex-btn-primary { background: linear-gradient(135deg, #7c5cff, #6d4df2); box-shadow: 0 6px 16px rgba(124,92,255,0.28); }
.ex-btn-ghost { background: rgba(255,255,255,0.03); }
.ex-btn-ghost:hover:not(:disabled) { background: rgba(255,255,255,0.07); }
.ex-btn-on { background: rgba(124,92,255,0.14); border-color: rgba(124,92,255,0.4); color: var(--text, #e7eaf0); }
.ex-chip { border-radius: 12px; }

.ex-item { border-radius: 12px; padding: 12px 14px; background: rgba(255,255,255,0.03); gap: 12px; }
.ex-item:hover { background: rgba(255,255,255,0.05); }
.ex-item-amount { font-size: 14px; }
.ex-mini { min-width: 40px; min-height: 40px; border-radius: 10px; }
.ex-item-actions { gap: 6px; }
.ex-group { gap: 8px; padding: 4px 0; }
.ex-group + .ex-group { border-top: 1px solid rgba(255,255,255,0.05); padding-top: 12px; margin-top: 4px; }

/* Form em bottom sheet (mobile) / modal (desktop) */
.ex-overlay { position: fixed; inset: 0; z-index: 60; background: rgba(7,9,14,0.72); backdrop-filter: blur(3px); display: flex; align-items: flex-end; justify-content: center; }
.ex-sheet { width: 100%; max-width: 560px; max-height: 92vh; overflow-y: auto; background: linear-gradient(180deg, #171c27 0%, #12161f 100%); border: 1px solid #1f2734; border-radius: 20px 20px 0 0; box-shadow: 0 -12px 40px rgba(0,0,0,0.5); }
.ex-sheet-head { position: sticky; top: 0; display: flex; justify-content: space-between; align-items: center; padding: 16px 18px; background: rgba(23,28,39,0.96); backdrop-filter: blur(6px); border-bottom: 1px solid rgba(255,255,255,0.06); }
.ex-sheet-title { font-size: 15px; font-weight: 800; }
.ex-form { border: none; background: transparent; border-radius: 0; padding: 16px 18px 24px; gap: 14px; }
@media (min-width: 720px) { .ex-overlay { align-items: center; padding: 24px; } .ex-sheet { border-radius: 20px; } }
@media (max-width: 719px) { .ex-search { max-width: none; flex: 1; } .ex-section { padding: 14px; } }

/* ── D1/D2/D3/D4/D5 ── */
.ex-section-head { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }
.ex-badge { display: inline-flex; align-items: center; font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.3px; padding: 2px 6px; border-radius: 999px; margin-left: 6px; border: 1px solid rgba(255,255,255,0.14); color: var(--muted, #a1a7b3); vertical-align: middle; }
.ex-badge-pending { color: var(--yellow, #e1b12c); border-color: rgba(225,177,44,0.45); background: rgba(225,177,44,0.1); }
.ex-badge-card { color: var(--blue, #3498db); border-color: rgba(52,152,219,0.4); background: rgba(52,152,219,0.1); }
.ex-mini-pay { color: var(--green, #2ecc71); border-color: rgba(46,204,113,0.45); }

.ex-bills { background: linear-gradient(180deg, #2e2b12 0%, #1b2010 100%); border: 1px solid #594e19; border-radius: 16px; padding: 14px 16px; display: flex; flex-direction: column; gap: 10px; box-shadow: 0 8px 20px rgba(0,0,0,0.25); }
.ex-bills-head { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap; }
.ex-bills-sum { display: flex; gap: 10px; font-size: 12px; font-weight: 700; font-variant-numeric: tabular-nums; flex-wrap: wrap; }
.ex-badge-late { color: var(--red, #e74c3c); }
.ex-bill { display: flex; align-items: center; gap: 10px; background: rgba(255,255,255,0.03); border: 1px solid rgba(255,255,255,0.06); border-radius: 12px; padding: 10px 12px; }
.ex-bill.late { border-color: rgba(231,76,60,0.4); }
.ex-bill-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.ex-bill-name { font-size: 13px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ex-bill-due { font-size: 11px; color: var(--muted, #a1a7b3); }
.ex-bill.late .ex-bill-due { color: var(--red, #e74c3c); }
.ex-bill-amount { font-size: 13px; font-weight: 800; font-variant-numeric: tabular-nums; }
@media (max-width: 719px) { .ex-bill { flex-wrap: wrap; } .ex-bill-amount { margin-left: auto; } }

/* ── H5: faturas dos cartões ── */
.ex-invoice { display: flex; align-items: center; gap: 10px; padding: 10px 0; border-bottom: 1px solid rgba(255,255,255,0.04); }
.ex-invoice:last-child { border-bottom: none; }
.ex-invoice-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.ex-invoice-top { display: flex; align-items: center; gap: 8px; }
.ex-invoice-name { font-size: 13px; font-weight: 700; }
.ex-invoice-state { font-size: 10px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.3px; padding: 2px 7px; border-radius: 999px; border: 1px solid rgba(255,255,255,0.16); color: var(--muted, #a1a7b3); }
.ex-st-aberta { color: var(--blue, #3498db); border-color: rgba(52,152,219,0.45); }
.ex-st-fechada { color: var(--yellow, #e1b12c); border-color: rgba(225,177,44,0.45); }
.ex-st-parcial { color: var(--yellow, #e1b12c); border-color: rgba(225,177,44,0.45); }
.ex-st-paga { color: var(--green, #2ecc71); border-color: rgba(46,204,113,0.45); }
.ex-invoice-sub { font-size: 11px; color: var(--muted, #a1a7b3); }
.ex-invoice-amt { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; }
.ex-invoice-total { font-size: 13px; font-weight: 800; font-variant-numeric: tabular-nums; }
@media (max-width: 719px) { .ex-invoice { flex-wrap: wrap; } .ex-invoice-amt { margin-left: auto; } }

/* ── Lançamentos v3 (lista por dia + barra enxuta) ── */
.ex-topbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; background: linear-gradient(180deg, #161b25 0%, #131825 100%); border: 1px solid #1a2232; border-radius: 14px; padding: 10px 12px; box-shadow: 0 8px 20px rgba(0,0,0,0.25); }
.ex-topbar .ex-search { flex: 1 1 200px; max-width: 320px; min-height: 40px; }
.ex-topbar .ex-monthnav { background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.08); border-radius: 10px; padding: 2px; }
.ex-topbar .ex-month { min-width: 62px; font-size: 12px; }
.ex-topbar .ex-typefilter .ex-chip { padding: 6px 9px; font-size: 11px; }
.ex-topbar .ex-monthnav .ex-btn-sm { border: none; background: transparent; min-height: 34px; padding: 4px 6px; }
.ex-topbar .ex-typefilter { background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.08); border-radius: 10px; padding: 2px; }
.ex-topbar .ex-typefilter .ex-chip { border: none; background: transparent; min-height: 34px; padding: 6px 12px; border-radius: 8px; }
.ex-topbar .ex-typefilter .ex-chip.active { background: rgba(124,92,255,0.18); color: var(--text, #e7eaf0); }
.ex-topbar .ex-btn-ghost { border-color: rgba(255,255,255,0.12); }
.ex-more { font-size: 12px; color: var(--muted, #a1a7b3); }
.ex-more > summary { cursor: pointer; font-weight: 700; color: var(--muted, #a1a7b3); width: fit-content; padding: 4px 2px; }
.ex-more-row { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 6px; }
.ex-daygroup { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.ex-daygroup + .ex-daygroup { border-top: 1px solid rgba(255,255,255,0.06); padding-top: 12px; margin-top: 6px; }
.ex-day-head { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 2px 2px; }
.ex-day-date { font-size: 11px; font-weight: 800; letter-spacing: 0.3px; text-transform: uppercase; color: var(--muted, #a1a7b3); white-space: nowrap; }
.ex-day-total { font-size: 12px; font-weight: 800; font-variant-numeric: tabular-nums; white-space: nowrap; }
.ex-day-items { display: flex; flex-direction: column; gap: 6px; }
.ex-item { cursor: pointer; }
.ex-item:hover { background: rgba(255,255,255,0.05); }
.ex-item:focus-visible { outline: 2px solid var(--brand, #7c5cff); outline-offset: 2px; }
.ex-item-ico { width: 34px; min-width: 34px; height: 34px; display: inline-flex; align-items: center; justify-content: center; border-radius: 10px; border: 1px solid; background: rgba(255,255,255,0.03); flex-shrink: 0; }
.ex-item-main { flex: 1; min-width: 0; }
.ex-item-cat { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; font-size: 13px; font-weight: 600; }
.ex-item-note { font-size: 12px; color: var(--muted, #a1a7b3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ex-item-right { align-items: flex-end; gap: 6px; flex-shrink: 0; }
.ex-item-amount { font-size: 14px; font-weight: 800; color: var(--red, #e74c3c); font-variant-numeric: tabular-nums; }
.ex-item-amount.ex-pos-t { color: var(--green, #2ecc71); }
.ex-badge { margin-left: 0; }
.ex-form-more { border: 1px solid rgba(255,255,255,0.08); border-radius: 10px; padding: 10px 12px; }
.ex-form-more > summary { cursor: pointer; font-size: 12px; font-weight: 800; color: var(--text, #e7eaf0); }
.ex-form-more-body { display: grid; gap: 12px; margin-top: 10px; }
.ex-btn-danger { color: var(--red, #e74c3c); border-color: rgba(231,76,60,0.35); }
.ex-more-inline > summary { cursor: pointer; font-size: 12px; font-weight: 800; color: var(--text, #e7eaf0); }
.ex-count { font-size: 12px; color: var(--muted, #a1a7b3); }
@media (max-width: 719px) {
  .ex-topbar .ex-search { max-width: none; flex: 1 1 100%; }
  .ex-topbar .ex-btn-primary { flex: 1 1 auto; justify-content: center; }
}

/* ── Lançamentos v4: visual coeso com o tema (glass neutro + acentos suaves) ── */
.ex-monthbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; background: linear-gradient(180deg, #161b25 0%, #131825 100%); border: 1px solid #1a2232; border-radius: 16px; padding: 12px 14px; box-shadow: 0 8px 20px rgba(0,0,0,0.25); }
.ex-month-nav { display: flex; align-items: center; gap: 10px; min-width: 0; }
.ex-month-arrow { width: 40px; height: 40px; border-radius: 50%; border: 1px solid rgba(255,255,255,0.1); background: rgba(255,255,255,0.04); color: var(--text, #e7eaf0); display: inline-flex; align-items: center; justify-content: center; cursor: pointer; flex-shrink: 0; transition: border-color 120ms ease, color 120ms ease, background 120ms ease; }
.ex-month-arrow:hover { border-color: var(--brand, #7c5cff); color: var(--brand, #7c5cff); background: rgba(124,92,255,0.10); }
.ex-month-center { position: relative; min-width: 150px; }
.ex-month-title-btn { display: inline-flex; flex-direction: column; align-items: flex-start; gap: 1px; min-height: 40px; padding: 4px 8px; border-radius: 10px; border: none; background: transparent; color: inherit; font: inherit; cursor: pointer; text-align: left; }
.ex-month-title-btn:hover { background: rgba(255,255,255,0.04); }
.ex-month-title-btn:focus-visible { outline: 2px solid var(--brand, #7c5cff); outline-offset: 2px; }
.ex-month-kicker { font-size: 10px; text-transform: uppercase; letter-spacing: 0.5px; color: var(--muted, #a1a7b3); font-weight: 700; }
.ex-month-title { display: inline-flex; align-items: baseline; gap: 4px; font-size: 23px; font-weight: 800; line-height: 1.1; color: var(--text, #e7eaf0); letter-spacing: -0.2px; }
.ex-month-year { font-size: 13px; font-weight: 700; color: var(--muted, #a1a7b3); margin-left: 2px; letter-spacing: 0; }
.ex-month-caret { align-self: center; color: var(--muted, #a1a7b3); margin-left: 2px; transition: transform 120ms ease; }
.ex-month-title-btn[aria-expanded="true"] .ex-month-caret { transform: rotate(180deg); }
.ex-month-pop { position: absolute; top: calc(100% + 8px); left: 0; z-index: 45; width: 264px; background: linear-gradient(180deg, #171c27 0%, #12161f 100%); border: 1px solid #273044; border-radius: 14px; padding: 10px; box-shadow: 0 14px 36px rgba(0,0,0,0.5); display: flex; flex-direction: column; gap: 8px; }
.ex-month-pop-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.ex-month-pop-year { font-size: 15px; font-weight: 800; color: var(--text, #e7eaf0); font-variant-numeric: tabular-nums; }
.ex-month-pop-arrow { width: 32px; height: 32px; border-radius: 8px; border: 1px solid rgba(255,255,255,0.1); background: rgba(255,255,255,0.04); color: var(--text, #e7eaf0); display: inline-flex; align-items: center; justify-content: center; cursor: pointer; }
.ex-month-pop-arrow:hover { border-color: var(--brand, #7c5cff); color: var(--brand, #7c5cff); }
.ex-month-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 4px; }
.ex-month-cell { min-height: 36px; border-radius: 9px; border: 1px solid transparent; background: rgba(255,255,255,0.03); color: var(--muted, #a1a7b3); font: inherit; font-size: 12px; font-weight: 700; cursor: pointer; }
.ex-month-cell:hover { background: rgba(255,255,255,0.07); color: var(--text, #e7eaf0); }
.ex-month-cell.current { border-color: rgba(255,255,255,0.18); color: var(--text, #e7eaf0); }
.ex-month-cell.active { background: rgba(124,92,255,0.2); border-color: rgba(124,92,255,0.5); color: var(--text, #e7eaf0); }
.ex-month-today { min-height: 34px; border-radius: 9px; border: 1px solid rgba(255,255,255,0.1); background: transparent; color: var(--brand, #7c5cff); font: inherit; font-size: 12px; font-weight: 700; cursor: pointer; }
.ex-month-today:hover { background: rgba(124,92,255,0.1); }
.ex-account-pick { position: relative; max-width: 100%; }
.ex-account-trigger { display: inline-flex; align-items: center; gap: 8px; background: rgba(255,255,255,0.04); border: 1px solid rgba(255,255,255,0.1); border-radius: 12px; padding: 6px 10px; color: var(--text, #e7eaf0); min-height: 44px; max-width: 240px; cursor: pointer; font: inherit; }
.ex-account-trigger:hover:not(:disabled) { border-color: var(--brand, #7c5cff); }
.ex-account-trigger:focus-visible { outline: 2px solid var(--brand, #7c5cff); outline-offset: 2px; }
.ex-account-trigger:disabled { opacity: 0.6; cursor: not-allowed; }
.ex-account-ico { width: 26px; height: 26px; border-radius: 8px; background: rgba(124,92,255,0.12); border: 1px solid rgba(124,92,255,0.28); color: var(--brand, #7c5cff); display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; }
.ex-account-trigger-text { display: flex; flex-direction: column; align-items: flex-start; min-width: 0; line-height: 1.2; }
.ex-account-pick-label { font-size: 10px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.4px; color: var(--muted, #a1a7b3); }
.ex-account-current { font-size: 13px; font-weight: 700; color: var(--text, #e7eaf0); max-width: 140px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ex-account-menu { position: absolute; top: calc(100% + 8px); right: 0; z-index: 50; width: 280px; max-width: calc(100vw - 32px); background: linear-gradient(180deg, #171c27 0%, #12161f 100%); border: 1px solid #273044; border-radius: 14px; padding: 8px; box-shadow: 0 14px 36px rgba(0,0,0,0.5); display: flex; flex-direction: column; gap: 6px; }
.ex-account-search { background: var(--bg, #0f1218); border: 1px solid var(--soft, #202633); border-radius: 9px; padding: 8px 10px; color: var(--text, #e7eaf0); font: inherit; font-size: 13px; min-height: 38px; width: 100%; }
.ex-account-search:focus { outline: none; border-color: var(--brand, #7c5cff); }
.ex-account-options { display: flex; flex-direction: column; gap: 2px; max-height: 260px; overflow-y: auto; }
.ex-account-option { display: flex; align-items: center; gap: 8px; width: 100%; padding: 8px; border: none; background: transparent; border-radius: 10px; color: var(--text, #e7eaf0); cursor: pointer; text-align: left; font: inherit; }
.ex-account-option:hover { background: rgba(255,255,255,0.05); }
.ex-account-option.active { background: rgba(124,92,255,0.12); }
.ex-account-option > svg:last-child { color: var(--brand, #7c5cff); margin-left: auto; flex-shrink: 0; }
.ex-account-opt-main { display: flex; flex-direction: column; gap: 1px; min-width: 0; flex: 1; }
.ex-account-opt-name { font-size: 13px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.ex-account-opt-sub { font-size: 11px; color: var(--muted, #a1a7b3); }
.ex-account-empty { padding: 10px; font-size: 12px; color: var(--muted, #a1a7b3); text-align: center; line-height: 1.5; }
@media (max-width: 560px) {
  .ex-monthbar { align-items: stretch; }
  .ex-month-nav { flex: 1 1 100%; justify-content: space-between; }
  .ex-month-center { align-items: center; text-align: center; }
  .ex-month-title-btn { align-items: center; }
  .ex-month-pop { left: 50%; transform: translateX(-50%); }
  .ex-account-pick { width: 100%; }
  .ex-account-trigger { width: 100%; max-width: none; }
  .ex-account-current { max-width: none; }
  .ex-account-menu { left: 0; right: 0; width: auto; }
}
.ex-hero { background: transparent; border: none; box-shadow: none; padding: 0; }
.ex-summary { gap: 10px; }
.ex-sum-card,
.ex-sum-in,
.ex-sum-out { background: linear-gradient(180deg, #161b25 0%, #131825 100%); border: 1px solid #1a2232; box-shadow: 0 8px 20px rgba(0,0,0,0.22); padding: 14px; }
.ex-sum-ico { border-radius: 10px; background: rgba(124,92,255,0.10); border: 1px solid rgba(124,92,255,0.22); margin-bottom: 4px; }
.ex-sum-in .ex-sum-ico { color: var(--green, #2ecc71); background: rgba(46,204,113,0.10); border-color: rgba(46,204,113,0.24); }
.ex-sum-out .ex-sum-ico { color: var(--red, #e74c3c); background: rgba(231,76,60,0.10); border-color: rgba(231,76,60,0.24); }
.ex-sum-label { font-size: 11px; letter-spacing: 0.4px; color: var(--muted, #a1a7b3); }
.ex-sum-value { font-size: 21px; }
.ex-sum-sub { color: var(--muted, #a1a7b3); }
.qa-root { background: linear-gradient(180deg, #161b25 0%, #131825 100%); border: 1px solid #1a2232; box-shadow: 0 8px 20px rgba(0,0,0,0.22); }
.qa-root.qa-expense,
.qa-root.qa-income { border-color: #1a2232; }
.qa-kind { background: rgba(255,255,255,0.04); border-color: rgba(255,255,255,0.08); }
.qa-amount-wrap { background: var(--bg, #0f1218); border-color: var(--soft, #202633); }
.qa-cat { background: rgba(255,255,255,0.03); border-color: rgba(255,255,255,0.08); color: var(--muted, #a1a7b3); }
.qa-cat.active { background: rgba(124,92,255,0.14); border-color: rgba(124,92,255,0.35); color: var(--text, #e7eaf0); }
.qa-select { background: var(--bg, #0f1218); border-color: var(--soft, #202633); }
.ex-topbar .ex-input { background: var(--bg, #0f1218); border-color: var(--soft, #202633); }
.ex-topbar .ex-chip { color: var(--muted, #a1a7b3); }
.ex-topbar .ex-chip:hover { color: var(--text, #e7eaf0); }
.ex-list .ex-section-title { color: var(--muted, #a1a7b3); }
.ex-item { transition: background 120ms ease, border-color 120ms ease; }
.ex-item:hover { border-color: rgba(124,92,255,0.28); }
.ex-topbar .ex-search { flex: 1 1 60px; min-width: 60px; width: auto; }
.ex-topbar { gap: 6px; padding: 8px 10px; }
.ex-topbar .ex-btn { flex-shrink: 0; padding: 8px 12px; }
.ex-topbar .ex-btn-primary { padding: 8px 14px; }
.ex-topbar .ex-typefilter,
.ex-topbar .ex-monthnav { flex-shrink: 0; }
.ex-topbar .ex-toolbar-spacer { display: none; }
.ex-topbar .ex-btn-primary { margin-left: auto; }
.qa-cats { flex-wrap: wrap; overflow-x: visible; padding-bottom: 0; scrollbar-width: none; }
.qa-cats::-webkit-scrollbar { display: none; }
@media (max-width: 560px) {
  .qa-cats { flex-wrap: nowrap; overflow-x: auto; }
}
/* ── Ações do topo (conta + ⋯) e busca/filtros dentro de Lançamentos ── */
.ex-month-actions { display: flex; align-items: center; gap: 8px; position: relative; margin-left: auto; }
.ex-more-menu { position: relative; }
.ex-more-trigger { width: 44px; height: 44px; border-radius: 12px; border: 1px solid rgba(255,255,255,0.1); background: rgba(255,255,255,0.04); color: var(--text, #e7eaf0); display: inline-flex; align-items: center; justify-content: center; cursor: pointer; flex-shrink: 0; }
.ex-more-trigger:hover { border-color: var(--brand, #7c5cff); color: var(--brand, #7c5cff); }
.ex-more-trigger:focus-visible { outline: 2px solid var(--brand, #7c5cff); outline-offset: 2px; }
.ex-more-pop { position: absolute; top: calc(100% + 8px); right: 0; z-index: 55; width: 236px; background: linear-gradient(180deg, #171c27 0%, #12161f 100%); border: 1px solid #273044; border-radius: 13px; padding: 6px; box-shadow: 0 14px 36px rgba(0,0,0,0.5); display: flex; flex-direction: column; gap: 2px; }
.ex-more-item { display: flex; align-items: center; gap: 8px; width: 100%; padding: 9px 10px; border: none; background: transparent; border-radius: 9px; color: var(--text, #e7eaf0); font: inherit; font-size: 12px; font-weight: 600; text-align: left; cursor: pointer; }
.ex-more-item:hover { background: rgba(255,255,255,0.06); }
.ex-more-item svg { color: var(--muted, #a1a7b3); flex-shrink: 0; }
.ex-list-head { align-items: center; }
.ex-list-title-wrap { display: flex; align-items: baseline; gap: 8px; }
.ex-list-tools { display: flex; align-items: center; gap: 6px; margin-left: auto; min-width: 0; }
.ex-list-search { display: flex; align-items: center; gap: 6px; background: var(--bg, #0f1218); border: 1px solid var(--soft, #202633); border-radius: 10px; padding: 0 8px; min-height: 38px; min-width: 200px; color: var(--muted, #a1a7b3); }
.ex-list-search:focus-within { border-color: var(--brand, #7c5cff); }
.ex-list-search input { border: none; background: transparent; color: var(--text, #e7eaf0); font: inherit; font-size: 12px; outline: none; min-height: 36px; width: 100%; min-width: 0; padding: 0; }
.ex-list-search input::-webkit-search-cancel-button { display: none; }
.ex-search-clear { border: none; background: transparent; color: var(--muted, #a1a7b3); cursor: pointer; font-size: 16px; line-height: 1; padding: 0 2px; }
.ex-search-clear:hover { color: var(--text, #e7eaf0); }
.ex-filter-btn { position: relative; width: 38px; height: 38px; border-radius: 10px; border: 1px solid var(--soft, #202633); background: rgba(255,255,255,0.03); color: var(--muted, #a1a7b3); display: inline-flex; align-items: center; justify-content: center; cursor: pointer; flex-shrink: 0; }
.ex-filter-btn:hover { color: var(--text, #e7eaf0); border-color: rgba(255,255,255,0.22); }
.ex-filter-btn.active { color: var(--brand, #7c5cff); border-color: rgba(124,92,255,0.5); background: rgba(124,92,255,0.12); }
.ex-filter-badge { position: absolute; top: -5px; right: -5px; min-width: 16px; height: 16px; padding: 0 4px; border-radius: 999px; background: var(--brand, #7c5cff); color: #fff; font-size: 10px; font-weight: 800; display: inline-flex; align-items: center; justify-content: center; }
.ex-adv-inline { background: rgba(255,255,255,0.02); border: 1px solid rgba(255,255,255,0.07); border-radius: 12px; padding: 10px; }
.ex-results-head { font-size: 12px; }
.ex-results-count { color: var(--muted, #a1a7b3); font-size: 12px; }
.ex-pending-hint { margin: 0; font-size: 12px; color: var(--muted, #a1a7b3); line-height: 1.5; }
.ex-pending-section { order: 0; }
@media (max-width: 640px) {
  .ex-list-head { align-items: stretch; }
  .ex-list-tools { width: 100%; margin-left: 0; }
  .ex-list-search { flex: 1; min-width: 0; }
  .ex-month-actions { width: 100%; }
  .ex-month-actions .ex-account-pick { flex: 1; width: auto; }
  .ex-month-actions .ex-account-trigger { width: 100%; }
  .ex-more-pop { right: 0; }
}
`;
if (typeof document !== 'undefined' && !document.getElementById('ex-styles')) {
  const style = document.createElement('style');
  style.id = 'ex-styles';
  style.textContent = EX_CSS;
  document.head.appendChild(style);
}
