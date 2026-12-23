// Modo demo (VITE_DEMO_MODE). Marca os registros criados pelo seed de demonstração.
// Assim que o usuário cadastra a PRIMEIRA conta própria, o modo demo se desliga e os
// dados de demonstração são removidos — sem precisar mexer no `.env`.
//
// Regra de detecção: "dado do usuário" = conta cujo id NÃO pertence ao seed. Contas são
// a entidade-âncora (evita falso positivo de transações criadas pelo próprio seed via
// DataChainEngine).
import type { DataService } from './DataService';

const DEMO_IDS_KEY = 'demo:ids';
const DEMO_DISABLED_KEY = 'demo:disabled';
const DEMO_MANUAL_KEY = 'demo:manual';

/** Ids fixos criados por `seedDemoData` — removidos mesmo se `demo:ids` se perdeu. */
const DEMO_ACCOUNT_IDS = new Set(['acct-e8', 'acct-ftmo', 'acct-wise', 'acct-c6', 'acct-xp', 'acct-binance']);
const DEMO_GOAL_IDS = new Set(['goal-emergency', 'goal-nw', 'goal-payout']);
const DEMO_POSITION_IDS = new Set(['pos-ivvb', 'pos-btc', 'pos-cdb', 'pos-apto']);

function normStore(store: string): string {
  return String(store).replace(/_/g, '').toLowerCase();
}

/**
 * Registro criado pelo seed de demonstração? Reconhece pelos ids fixos/prefixos
 * (o DataService re-stampa `deviceId` em todo put, então não dá pra usar deviceId).
 */
export function isSeedDemoRecord(store: string, rec: unknown): boolean {
  if (!rec || typeof rec !== 'object') return false;
  const r = rec as Record<string, unknown>;
  const id = typeof r.id === 'string' ? r.id : '';
  switch (normStore(store)) {
    case 'accounts':
      return DEMO_ACCOUNT_IDS.has(id);
    case 'propextensions': {
      const acct = typeof r.accountId === 'string' ? r.accountId : '';
      return DEMO_ACCOUNT_IDS.has(acct);
    }
    case 'trades':
      return /^trade-demo-\d+$/.test(id);
    case 'payouts':
      return id === 'payout-demo';
    case 'goals':
      return DEMO_GOAL_IDS.has(id);
    case 'positions':
      return DEMO_POSITION_IDS.has(id);
    case 'optionlegs':
      return id.startsWith('leg-demo-');
    case 'optiontemplates':
      return id === 'tpl-demo-wheel';
    case 'optionchain':
      return r.source === 'computed' && id.startsWith('PETR4:');
    case 'transactions':
      return id.startsWith('payout-demo:') || id.startsWith('optprem:grp-demo-');
    default:
      return false;
  }
}

/** Meta gravado pelo seed de demonstração (settings do módulo Opções). */
export function isSeedDemoMeta(rec: unknown): boolean {
  if (!rec || typeof rec !== 'object') return false;
  const r = rec as { key?: unknown; value?: unknown };
  if (r.key !== 'options.settings') return false;
  const v = r.value as { spots?: Record<string, unknown>; ratePct?: unknown; defaultMultiplier?: unknown } | null;
  return !!v && typeof v === 'object' && v.spots?.PETR4 === 38 && v.ratePct === 11 && v.defaultMultiplier === 100;
}

export interface DemoIds {
  accounts: string[];
  transactions: string[];
  trades: string[];
  payouts: string[];
  goals: string[];
  positions: string[];
  propExtensions: string[];
  firms: string[];
  optionLegs?: string[];
  optionTemplates?: string[];
  optionChain?: string[];
}

type StoreKey =
  | 'accounts'
  | 'transactions'
  | 'trades'
  | 'payouts'
  | 'goals'
  | 'positions'
  | 'propExtensions'
  | 'optionLegs'
  | 'optionTemplates'
  | 'optionChain';

const STORES: Array<[keyof DemoIds, StoreKey]> = [
  ['accounts', 'accounts'],
  ['transactions', 'transactions'],
  ['trades', 'trades'],
  ['payouts', 'payouts'],
  ['goals', 'goals'],
  ['positions', 'positions'],
  ['propExtensions', 'propExtensions'],
  ['optionLegs', 'optionLegs'],
  ['optionTemplates', 'optionTemplates'],
  ['optionChain', 'optionChain'],
];

/** Ids gravados pelo seed (null se o seed nunca rodou). */
export async function getDemoIds(ds: DataService): Promise<DemoIds | null> {
  const rec = await ds.meta.getKey(DEMO_IDS_KEY);
  const v = rec?.value as DemoIds | undefined;
  return v && typeof v === 'object' ? v : null;
}

/** Registra os ids criados pelo seed. */
export async function setDemoIds(ds: DataService, ids: DemoIds): Promise<void> {
  await ds.meta.setKey(DEMO_IDS_KEY, ids);
}

/** O modo demo já foi desligado (não volta nem com banco vazio). */
export async function isDemoDisabled(ds: DataService): Promise<boolean> {
  const rec = await ds.meta.getKey(DEMO_DISABLED_KEY);
  return rec?.value === true;
}

/** Desliga o modo demo permanentemente. */
export async function disableDemo(ds: DataService): Promise<void> {
  await ds.meta.setKey(DEMO_DISABLED_KEY, true);
}

/** O seed de demo foi criado manualmente pelo botão (não apagar automático)? */
export async function isManualDemo(ds: DataService): Promise<boolean> {
  const rec = await ds.meta.getKey(DEMO_MANUAL_KEY);
  return rec?.value === true;
}

/** Marca que o seed de demo foi uma ação explícita do usuário. */
export async function setManualDemo(ds: DataService, value: boolean): Promise<void> {
  await ds.meta.setKey(DEMO_MANUAL_KEY, value);
}

/** Existe algum registro do seed de demonstração no banco local? */
export async function hasSeedDemoData(ds: DataService): Promise<boolean> {
  for (const [, store] of STORES) {
    try {
      const repo = ds[store] as unknown as { list: () => Promise<unknown[]> };
      const list = await repo.list();
      if (list.some((rec) => isSeedDemoRecord(store, rec))) return true;
    } catch {
      /* store indisponível — segue */
    }
  }
  try {
    const settings = await ds.meta.getKey('options.settings');
    if (settings && isSeedDemoMeta(settings)) return true;
  } catch {
    /* noop */
  }
  return false;
}

/**
 * O usuário já tem dados próprios? Considera apenas contas: a primeira conta que não é
 * do seed significa que ele começou a usar o app de verdade.
 */
export async function hasUserData(ds: DataService): Promise<boolean> {
  const ids = await getDemoIds(ds);
  const demoAccounts = new Set(ids?.accounts ?? []);
  const accounts = await ds.accounts.list();
  return accounts.some((a) => !demoAccounts.has(a.id));
}

/**
 * Remove os registros de demonstração (pelos ids do seed) e desliga o modo demo.
 * Nunca toca em registros do usuário.
 */
export async function clearDemoData(ds: DataService): Promise<void> {
  const ids = await getDemoIds(ds);
  const toRemove = new Map<StoreKey, Set<string>>();
  const add = (store: StoreKey, id: string) => {
    if (!toRemove.has(store)) toRemove.set(store, new Set());
    toRemove.get(store)!.add(id);
  };
  for (const [idKey, store] of STORES) {
    for (const id of ids?.[idKey] ?? []) if (id) add(store, String(id));
    try {
      const repo = ds[store] as unknown as { list: () => Promise<Array<Record<string, unknown>>> };
      const list = await repo.list();
      for (const rec of list) {
        // `prop_extensions` usa accountId como chave; os demais usam id.
        const recId = store === 'propExtensions' ? rec.accountId : rec.id;
        if ((recId != null && (ids?.[idKey] ?? []).includes(String(recId))) || isSeedDemoRecord(store, rec)) {
          if (recId != null) add(store, String(recId));
        }
      }
    } catch {
      /* store indisponível — segue */
    }
  }
  for (const [store, idSet] of toRemove) {
    // `ds[store]` é o repositório correspondente (todos expõem remove(id)).
    const repo = ds[store] as unknown as { remove: (id: string, opts?: { source?: string }) => Promise<void> };
    for (const id of idSet) {
      try {
        // Source padrão ('local'): o listener de sync propaga o DELETE para a nuvem.
        // Antes usava 'restore', que o sync ignora — os dados demo voltavam no pull.
        await repo.remove(id);
      } catch {
        /* registro já ausente — segue */
      }
    }
  }
  // Settings demo do módulo Opções (spot PETR4 = 38 etc.).
  try {
    const settings = await ds.meta.getKey('options.settings');
    if (settings && isSeedDemoMeta(settings)) await ds.meta.remove(settings.id);
  } catch {
    /* noop */
  }
  // Firms NÃO são apagadas: o usuário pode ter cadastrado as dele (só editar/remover na UI).
  await disableDemo(ds);
  await ds.meta.setKey(DEMO_MANUAL_KEY, null);
  // Limpa o marcador para não repetir o trabalho.
  await ds.meta.setKey(DEMO_IDS_KEY, null);
}
