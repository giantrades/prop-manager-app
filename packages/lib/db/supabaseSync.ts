// STAGE 7 — supabaseSync. Fio de sync do app-db v3 -> Supabase (borda snake_case).
// Só converte chaves de TOPO (os valores de objeto/array vão como JSONB, preservando
// o camelCase interno do app). NUNCA toca campo financeiro com merge cego — usa o
// SyncEngine (Opção B) pra push, e pull consolidado por página.
//
// // SUPABASE BOUNDARY — snake_case apenas aqui.

import type { DataService } from './DataService';
import type { SyncedRecord, StoreName } from './types';
import { SyncEngine, pullAllPages } from './syncEngine';
import { keyPathFor } from './adapter';
import { EVENTS } from './events';
import { nowIso } from './dateUtils';
import { isSeedDemoRecord, isSeedDemoMeta } from './demoMode';
import {
  TOMBSTONES_META_KEY,
  type TombstoneMap,
  normalizeTombstones,
  mergeTombstones,
  addTombstonesToMap,
  tombstoneAt,
  removeTombstone,
  tombstonesEqual,
  readTombstones,
  writeTombstones,
} from './tombstones';

/** Store -> tabela Supabase. `meta` sincroniza tudo, menos as chaves de device em
 *  `isSyncedMetaKey` (cursores, caches, credenciais da ponte). */
const TABLE_BY_ENTITY: Partial<Record<StoreName, string>> = {
  accounts: 'accounts',
  prop_extensions: 'prop_extensions',
  transactions: 'transactions',
  positions: 'positions',
  trades: 'trades',
  payouts: 'payouts',
  goals: 'goals',
  tax_records: 'tax_records',
  snapshots_networth: 'snapshots_networth',
  firm_costs: 'firm_costs',
  cards: 'cards',
  option_legs: 'option_legs',
  option_templates: 'option_templates',
  strategies: 'strategies',
  robots: 'robots',
  strategyRules: 'strategy_rules',
  meta: 'app_meta',
};

/** Coluna de conflito do upsert por tabela. Default: `id`. */
const CONFLICT_BY_TABLE: Record<string, string> = {
  app_meta: 'user_id,id',
  cards: 'user_id,id',
  // prop_extensions NÃO tem `id`: a PK é `account_id` (ver migration 008/007).
  prop_extensions: 'account_id',
};

function onConflictFor(table: string): string {
  return CONFLICT_BY_TABLE[table] ?? 'id';
}

/** Coluna que identifica o registro no DELETE (prop_extensions usa account_id). */
const KEY_BY_TABLE: Record<string, string> = {
  prop_extensions: 'account_id',
};

/**
 * Sync de `meta`: por PADRÃO sincroniza tudo (categorias, orçamento, regras, marcos,
 * checklist, CDI/FX, firms, vínculo conexão...). Só fica local o que é do DEVICE:
 * cursores/caches e credenciais da ponte, conflitos de sync e flags de demo.
 */
const LOCAL_META_EXACT = new Set<string>([
  'sync:conflicts',
  'price:alerts:fired',
  'pricecache-v1',
  'demo:disabled',
  'demo:ids',
  'demo:manual',
  'bridge:url',
  'bridge:token',
]);
const LOCAL_META_PREFIXES = ['bridge:quantower:', 'qt:', 'pricecache'];

/** A chave de meta sincroniza? (denylist: tudo menos estado do device) */export function isSyncedMetaKey(key: unknown): boolean {
  if (typeof key !== 'string' || !key) return false;
  if (LOCAL_META_EXACT.has(key)) return false;
  return !LOCAL_META_PREFIXES.some((p) => key.startsWith(p));
}

const ENTITY_BY_STORE: Record<string, string> = {
  account: 'accounts',
  transaction: 'transactions',
  trade: 'trades',
  payout: 'payouts',
  goal: 'goals',
  position: 'positions',
  card: 'cards',
  option_leg: 'option_legs',
  option_template: 'option_templates',
  prop_extension: 'prop_extensions',
  tax_record: 'tax_records',
  snapshot_networth: 'snapshots_networth',
  firm_cost: 'firm_costs',
  strategy: 'strategies',
  robot: 'robots',
  strategy_rule: 'strategyRules',
  meta: 'meta',
};

/** store -> entityType (para as regras de campo financeiro da Opção B). */
const STORE_ENTITY: Partial<Record<StoreName, string>> = {
  accounts: 'account',
  transactions: 'transaction',
  trades: 'trade',
  payouts: 'payout',
  goals: 'goal',
  positions: 'position',
  cards: 'card',
  option_legs: 'option_leg',
  option_templates: 'option_template',
  prop_extensions: 'prop_extension',
  tax_records: 'tax_record',
  snapshots_networth: 'snapshot_networth',
  firm_costs: 'firm_cost',
  strategies: 'strategy',
  robots: 'robot',
  strategyRules: 'strategy_rule',
};

// ---------------------------------------------------------------------------
// camel <-> snake (topo)
// ---------------------------------------------------------------------------

/** Campos com acrônimo no fim (`maxDD`) que o snake_case ingênuo erraria
 *  (`max_d_d`). Mapa explícito para os dois sentidos. */
const SNAKE_BY_CAMEL: Record<string, string> = {
  maxDD: 'max_dd',
  trailingDD: 'trailing_dd',
  dailyDD: 'daily_dd',
};
const CAMEL_BY_SNAKE: Record<string, string> = Object.fromEntries(
  Object.entries(SNAKE_BY_CAMEL).map(([camel, snake]) => [snake, camel]),
);

function toSnake(key: string): string {
  if (SNAKE_BY_CAMEL[key]) return SNAKE_BY_CAMEL[key];
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase();
}

function toCamel(key: string): string {
  if (CAMEL_BY_SNAKE[key]) return CAMEL_BY_SNAKE[key];
  return key.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
}

/** Converte chaves de topo de camelCase -> snake_case (valores preservados). */
export function camelToSnake(record: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    out[toSnake(k)] = v;
  }
  return out;
}

/** Converte chaves de topo de snake_case -> camelCase (valores preservados). */
export function snakeToCamel(record: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    if (k === 'user_id') continue; // borda: não vaza user_id pro domínio.
    out[toCamel(k)] = v;
  }
  return out;
}

/** Remove chaves com valor `undefined` (o JSON as descarta; o conjunto efetivo de colunas
 *  enviadas é só o de valores definidos). */
function compactRow(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) if (v !== undefined) out[k] = v;
  return out;
}

/**
 * Agrupa linhas pelo CONJUNTO DE COLUNAS (assinatura das chaves).
 *
 * POR QUÊ: o PostgREST faz o upsert em LOTE numa ÚNICA instrução, com a UNIÃO das chaves do
 * payload, preenchendo com NULL as chaves ausentes em algumas linhas. Como NULL explícito
 * IGNORA o DEFAULT do banco, uma conta criada pela ponte (`disabled: false`) e uma conta demo
 * (sem a chave `disabled`) no mesmo lote faziam as demais virarem `disabled = NULL` →
 * `23502` no pushAll. Separando por conjunto de colunas, cada upsert fica com colunas
 * consistentes e o que falta usa o DEFAULT do banco.
 */
export function groupRowsByKeys(
  rows: Array<Record<string, unknown>>,
): Array<Array<Record<string, unknown>>> {
  const groups = new Map<string, Array<Record<string, unknown>>>();
  for (const row of rows) {
    const sig = Object.keys(row).sort().join('\u0001');
    const g = groups.get(sig);
    if (g) g.push(row);
    else groups.set(sig, [row]);
  }
  return [...groups.values()];
}

// ---------------------------------------------------------------------------
// createSupabaseSync — push + pull
// ---------------------------------------------------------------------------

export interface SupabaseClientLike {
  from: (t: string) => any;
  channel: (name: string) => any;
  removeChannel: (ch: any) => unknown;
}

export interface SyncConflict {
  /** `${entityType}:${recordId}` */
  id: string;
  entityType: string;
  recordId: string;
  /** Campos financeiros divergentes (Opção B). */
  fields: string[];
  local: Record<string, unknown>;
  remote: Record<string, unknown>;
  detectedAt: string;
}

export const SYNC_CONFLICTS_KEY = 'sync:conflicts';

export interface PullResult {
  applied: number;
  conflicts: number;
  /** Quantas linhas existem na nuvem por store (0 = tabela vazia p/ esse usuário). */
  remoteCounts: Record<string, number>;
  /** Stores que vieram VAZIOS da nuvem — usado p/ backfill do aparelho de origem. */
  emptyStores: StoreName[];
  /** Registros que existem SÓ neste aparelho (id ausente na nuvem) por store. */
  localOnlyCounts: Record<string, number>;
  /** IDs desses registros — base do backfill único do aparelho de origem. */
  localOnly: Record<string, string[]>;
  /** Falhas por tabela (pull NÃO aborta: as demais continuam). */
  errors: string[];
}

export interface SupabaseSync {
  push: (batch: Array<{ entityType: string; record: SyncedRecord }>) => Promise<{ count: number; entityCounts: Record<string, number> }>;
  pull: () => Promise<PullResult>;
  /** Apaga no Supabase (exclusão local propaga para a nuvem). Retorna quantos foram. */
  remove: (entityType: string, id: string) => Promise<number>;
  /** Apaga vários registros em lote no Supabase (exclusão em massa). */
  removeMany: (entityType: string, ids: string[]) => Promise<number>;
  /** Registra lápides locais imediatamente (impede ressurreição no próximo pull). */
  noteLocalDelete: (entityType: string, ids: string[]) => void;
  /**
   * Reenvia TODO o banco local para a nuvem (reparo). Use quando o remoto tem lixo/legado
   * e o aparelho é a fonte da verdade — depois os outros aparelhos puxam isso.
   */
  pushAll: () => Promise<{ count: number; entityCounts: Record<string, number> }>;
  listConflicts: () => Promise<SyncConflict[]>;
  resolveConflictChoice: (conflictId: string, choice: 'mine' | 'theirs') => Promise<boolean>;
  /** Assina mudanças remotas (trades/transactions) → chama `onRemoteChange`. Retorna unsubscribe. */
  subscribe: (onRemoteChange: () => void) => Promise<() => void>;
}

/**
 * Texto legível de um erro do Supabase/PostgREST (que vem como objeto — antes aparecia
 * "[object Object]" na UI). Prefere `message`, depois `details`/`hint`, depois JSON.
 */
export function errText(err: unknown): string {
  if (err == null) return 'erro desconhecido';
  if (typeof err === 'string') return err;
  const e = err as { message?: string; details?: string; hint?: string; code?: string };
  const parts = [e.message, e.details, e.hint].filter((s) => typeof s === 'string' && s);
  if (parts.length) return `${parts.join(' — ')}${e.code ? ` (${e.code})` : ''}`;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

/** Igualdade com tolerância numérica (NUMERIC do Postgres pode vir como string). */
function numEq(a: unknown, b: unknown): boolean {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  const na = typeof a === 'number' ? a : Number(a);
  const nb = typeof b === 'number' ? b : Number(b);
  if (Number.isNaN(na) || Number.isNaN(nb)) return a === b;
  return Math.abs(na - nb) < 1e-9;
}

function sameRecordContent(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const skip = new Set(['updatedAt', 'deviceId', 'version']);
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) {
    if (skip.has(k)) continue;
    const av = a[k];
    const bv = b[k];
    if (typeof av === 'number' || typeof bv === 'number') {
      if (!numEq(av, bv)) return false;
    } else if (JSON.stringify(av) !== JSON.stringify(bv)) {
      return false;
    }
  }
  return true;
}

/**
 * Cria as funções de push/pull ligadas ao `supabase` client. `getUserId` lê o usuário
 * autenticado (retorna null se não logado → sync vira no-op, RLS protege).
 */
export function createSupabaseSync(
  supabase: SupabaseClientLike,
  ds: DataService,
  getUserId: () => Promise<string | null>,
): SupabaseSync {
  const push = async (batch) => {
    const userId = await getUserId();
    if (!userId) return { count: 0, entityCounts: {} };

    const byTable = new Map<string, Array<Record<string, unknown>>>();
    for (const { entityType, record } of batch) {
      const store = ENTITY_BY_STORE[entityType];
      const table = store ? TABLE_BY_ENTITY[store as StoreName] : undefined;
      if (!table) continue;
      // Dados de demonstração NUNCA sobem para a nuvem.
      if (store !== 'meta' && store && isSeedDemoRecord(store, record)) continue;
      // Meta: sobe tudo menos estado do device (denylist) e settings demo.
      if (store === 'meta' && !isSyncedMetaKey((record as unknown as { key?: string }).key)) continue;
      if (store === 'meta' && isSeedDemoMeta(record)) continue;
      if (!byTable.has(table)) byTable.set(table, []);
      byTable.get(table)!.push(compactRow({ ...camelToSnake(record as Record<string, unknown>), user_id: userId }));
    }

    let count = 0;
    const entityCounts: Record<string, number> = {};
    const failures: string[] = [];
    for (const [table, rows] of byTable) {
      if (rows.length === 0) continue;
      const onConflict = onConflictFor(table);
      // Upsert em SUB-GRUPOS com o MESMO conjunto de colunas (ver groupRowsByKeys): evita o
      // NULL que o PostgREST injeta nas chaves ausentes quando o lote mistura formatos.
      for (const group of groupRowsByKeys(rows)) {
        const { error } = await supabase.from(table).upsert(group, { onConflict });
        if (error) {
          // app_meta é opcional (migration pode não ter rodado) — não derruba os demais.
          if (table === 'app_meta') {
            // eslint-disable-next-line no-console
            console.warn('[sync] app_meta indisponível — rode 003_app_meta.sql:', errText(error));
            break;
          }
          // NÃO aborta as demais tabelas/grupos: só relata e segue (a tabela ruim é
          // reprocessada no próximo ciclo; o upsert é idempotente).
          failures.push(`push ${table}: ${errText(error)}`);
          continue;
        }
        count += group.length;
        entityCounts[table] = (entityCounts[table] ?? 0) + group.length;
      }
    }
    if (failures.length > 0) {
      throw new Error(failures.join(' | '));
    }
    return { count, entityCounts };
  };

  /**
   * Remove no Supabase. Usado quando um registro é EXCLUÍDO localmente (o push antigo só
   * fazia upsert, então a exclusão nunca chegava na nuvem nem nos outros aparelhos).
   */
  const remove = async (entityType: string, id: string): Promise<number> => {
    const userId = await getUserId();
    if (!userId || !id) return 0;
    const store = ENTITY_BY_STORE[entityType];
    const table = store ? TABLE_BY_ENTITY[store as StoreName] : undefined;
    if (!table) return 0;
    const keyCol = KEY_BY_TABLE[table] ?? 'id';
    const { error } = await supabase.from(table).delete().eq('user_id', userId).eq(keyCol, id);
    if (error) throw new Error(`delete ${table}: ${errText(error)}`);
    return 1;
  };

  const removeMany = async (entityType: string, ids: string[]): Promise<number> => {
    const userId = await getUserId();
    if (!userId) return 0;
    const store = ENTITY_BY_STORE[entityType];
    const table = store ? TABLE_BY_ENTITY[store as StoreName] : undefined;
    if (!table) return 0;
    const keyCol = KEY_BY_TABLE[table] ?? 'id';
    const unique = [...new Set(ids.map((x) => String(x ?? '')).filter(Boolean))];
    if (unique.length === 0) return 0;
    let removed = 0;
    for (let i = 0; i < unique.length; i += 100) {
      const chunk = unique.slice(i, i + 100);
      const { error } = await supabase.from(table).delete().eq('user_id', userId).in(keyCol, chunk);
      if (error) throw new Error(`delete ${table}: ${errText(error)}`);
      removed += chunk.length;
    }
    return removed;
  };

  // Lápides locais: gravadas em `meta:sync:tombstones` (sincroniza via app_meta)
  // e mantidas em memória até persistir (evita corrida com um pull logo após excluir).
  let pendingTombstones: TombstoneMap = {};
  let tombstoneTimer: ReturnType<typeof setTimeout> | null = null;
  let tombstoneSaving: Promise<void> | null = null;

  const flushPendingTombstones = async (): Promise<void> => {
    if (tombstoneTimer) {
      clearTimeout(tombstoneTimer);
      tombstoneTimer = null;
    }
    if (Object.keys(pendingTombstones).length === 0) {
      if (tombstoneSaving) await tombstoneSaving;
      return;
    }
    const batch = pendingTombstones;
    pendingTombstones = {};
    const run = async () => {
      try {
        const current = await readTombstones(ds);
        const merged = mergeTombstones(current, batch);
        if (!tombstonesEqual(current, merged)) await writeTombstones(ds, merged);
      } catch {
        pendingTombstones = mergeTombstones(pendingTombstones, batch);
      }
    };
    const next = tombstoneSaving ? tombstoneSaving.then(run) : run();
    tombstoneSaving = next.finally(() => { tombstoneSaving = null; });
    await next;
    if (Object.keys(pendingTombstones).length > 0) await flushPendingTombstones();
  };

  const noteLocalDelete = (entityType: string, ids: string[]): void => {
    if (!entityType || entityType === 'meta' || !Array.isArray(ids) || ids.length === 0) return;
    pendingTombstones = addTombstonesToMap(pendingTombstones, entityType, ids, nowIso());
    if (!tombstoneTimer) {
      tombstoneTimer = setTimeout(() => {
        tombstoneTimer = null;
        void flushPendingTombstones().catch((e) => console.error('[sync] tombstones falhou', e));
      }, 40);
    }
  };

  const pull = async (): Promise<PullResult> => {
    const userId = await getUserId();
    if (!userId) {
      return {
        applied: 0, conflicts: 0, remoteCounts: {}, emptyStores: [], localOnlyCounts: {}, localOnly: {}, errors: [],
      };
    }
    const startedAt = Date.now();
    const entityCounts: Record<string, number> = {};
    const remoteCounts: Record<string, number> = {};
    const emptyStores: StoreName[] = [];
    const remoteIdsByStore = new Map<StoreName, Set<string>>();
    const errors: string[] = [];
    const localNewer: Array<{ entityType: string; record: SyncedRecord }> = [];
    const remoteDeletes = new Map<string, Set<string>>();
    const queueRemoteDelete = (entityType: string, id: string) => {
      if (!entityType || !ENTITY_BY_STORE[entityType]) return;
      const set = remoteDeletes.get(entityType) ?? new Set<string>();
      set.add(String(id));
      remoteDeletes.set(entityType, set);
    };
    const flushRemoteDeletes = async () => {
      for (const [entityType, ids] of [...remoteDeletes]) {
        remoteDeletes.delete(entityType);
        if (ids.size === 0) continue;
        try {
          await removeMany(entityType, [...ids]);
        } catch (e) {
          errors.push(`delete ${entityType}: ${errText(e)}`);
        }
      }
    };
    let applied = 0;
    const conflicts = 0;

    // 1) Persiste/ler lápides locais e remove do Supabase ANTES de buscar
    //    (exclusão local nunca volta no pull).
    await flushPendingTombstones();
    let tombstones: TombstoneMap = await readTombstones(ds);
    if (Object.keys(pendingTombstones).length > 0) {
      tombstones = mergeTombstones(tombstones, pendingTombstones);
    }
    let tombstonesChanged = false;
    for (const [entityType, rows] of Object.entries(tombstones)) {
      const store = ENTITY_BY_STORE[entityType] as StoreName | undefined;
      if (!store || store === 'meta' || !TABLE_BY_ENTITY[store]) continue;
      for (const [id, deletedAt] of Object.entries(rows)) {
        try {
          const local = await ds.get<SyncedRecord>(store, id);
          if (local) {
            const localMs = Date.parse(local.updatedAt);
            const delMs = Date.parse(deletedAt);
            if (Number.isFinite(localMs) && Number.isFinite(delMs) && localMs > delMs) {
              removeTombstone(tombstones, entityType, id);
              tombstonesChanged = true;
              continue;
            }
          }
          queueRemoteDelete(entityType, id);
        } catch { /* noop */ }
      }
    }
    await flushRemoteDeletes();

    // Meta primeiro (para puxar lápides remotas antes de aplicar as demais tabelas).
    const tableEntries = Object.entries(TABLE_BY_ENTITY).sort(([a], [b]) =>
      (a === 'meta' ? -1 : b === 'meta' ? 1 : 0));
    for (const [store, table] of tableEntries) {
      if (!table) continue;
      const storeName = store as StoreName;
      const entityType = STORE_ENTITY[storeName] ?? storeName;
      let rows: unknown[];
      try {
        // IMPORTANTE: o builder do supabase NÃO resolve pra array — resolve pra
        // `{ data, error }`. Antes passávamos o builder direto pro pullAllPages, que
        // descartava tudo por não ser Array → o pull NUNCA aplicava nada (celular vazio).
        rows = await pullAllPages(async (win) => {
          const { data, error } = await supabase
            .from(table)
            .select('*')
            .eq('user_id', userId)
            .range(win.from, win.to);
          if (error) throw new Error(errText(error));
          return Array.isArray(data) ? data : [];
        });
      } catch (e) {
        // app_meta pode não existir ainda — segue sem ele. Nas demais tabelas, NÃO aborta
        // o pull inteiro (uma tabela quebrada não pode esconder todas as outras).
        if (table === 'app_meta') continue;
        errors.push(`${table}: ${errText(e)}`);
        continue;
      }
      remoteCounts[storeName] = rows.length;
      if (rows.length === 0 && table !== 'app_meta') emptyStores.push(storeName);
      remoteIdsByStore.set(storeName, new Set(rows.map((row) => String((row as Record<string, unknown>).id ?? ''))));
      for (const row of rows) {
        const rec = snakeToCamel(row as Record<string, unknown>) as unknown as SyncedRecord;
        // Demo que já foi parar na nuvem: apaga no remoto e NUNCA aplica localmente.
        if (storeName !== 'meta' && isSeedDemoRecord(storeName, rec)) {
          try {
            const demoKey = (rec as unknown as Record<string, unknown>)[keyPathFor(storeName)] ?? (rec as { id?: unknown }).id;
            if (demoKey != null) {
              const keyCol = KEY_BY_TABLE[table] ?? 'id';
              await supabase.from(table).delete().eq('user_id', userId).eq(keyCol, String(demoKey));
            }
          } catch {
            /* best effort — tenta no próximo pull */
          }
          continue;
        }
        if (storeName === 'meta' && isSeedDemoMeta(rec)) {
          try {
            const demoId = (rec as unknown as { id?: unknown }).id;
            if (demoId != null) await supabase.from(table).delete().eq('user_id', userId).eq('id', String(demoId));
          } catch {
            /* best effort */
          }
          continue;
        }
        // Meta: ignora chaves de device (defesa extra).
        if (storeName === 'meta' && !isSyncedMetaKey((rec as unknown as { key?: string }).key)) continue;
        // Lápides sincronizadas: MERGE por união (nunca LWW que perca exclusões).
        if (storeName === 'meta' && (rec as unknown as { key?: string }).key === TOMBSTONES_META_KEY) {
          const remoteMap = normalizeTombstones((rec as unknown as { value?: unknown }).value);
          const merged = mergeTombstones(tombstones, remoteMap);
          if (!tombstonesEqual(tombstones, merged)) {
            tombstones = merged;
            tombstonesChanged = true;
          }
          continue;
        }
        // Chave primária real de cada store (prop_extensions usa accountId).
        const key = (rec as unknown as Record<string, unknown>)[keyPathFor(storeName)] ?? rec.id;
        if (key == null) continue;
        try {
          const rowEntityType = STORE_ENTITY[storeName] ?? storeName;
          const tbAt = tombstoneAt(tombstones, rowEntityType, String(key));
          if (tbAt) {
            const recMs = Date.parse(rec.updatedAt);
            const tbMs = Date.parse(tbAt);
            if (!(Number.isFinite(recMs) && Number.isFinite(tbMs) && recMs > tbMs)) {
              // Registro excluído: não aplica, remove local se ainda existir e apaga no remoto.
              const local = await ds.get<SyncedRecord>(storeName, String(key));
              if (local) await ds.remove(storeName, String(key), { source: 'sync:pull' });
              queueRemoteDelete(rowEntityType, String(key));
              continue;
            }
            // Remoto mais novo que a exclusão (recriado/editado depois): descarta a lápide.
            removeTombstone(tombstones, rowEntityType, String(key));
            tombstonesChanged = true;
          }
          const local = await ds.get<SyncedRecord>(storeName, String(key));
          if (!local) {
            await ds.put(storeName, rec, { source: 'sync:pull', preserveMeta: true });
            applied += 1;
            entityCounts[storeName] = (entityCounts[storeName] ?? 0) + 1;
            continue;
          }
          if (local.updatedAt === rec.updatedAt && local.deviceId === rec.deviceId) continue;

          // Reconciliação 100% automática: vence o registro com `updatedAt` mais recente.
          // - Remoto mais novo (ou empate): aplica o remoto preservando updatedAt/deviceId
          //   (sem re-carimbar) para os aparelhos convergirem sem loop.
          // - Local mais novo: mantém o local e envia para a nuvem no fim do pull.
          const localMs = Date.parse(local.updatedAt);
          const remoteMs = Date.parse(rec.updatedAt);
          const localIsNewer = Number.isFinite(localMs) && Number.isFinite(remoteMs) && localMs > remoteMs;
          if (localIsNewer) {
            if (!sameRecordContent(local as unknown as Record<string, unknown>, rec as unknown as Record<string, unknown>)) {
              localNewer.push({ entityType, record: local });
            }
            continue;
          }
          await ds.put(storeName, rec, { source: 'sync:pull', preserveMeta: true });
          applied += 1;
          entityCounts[storeName] = (entityCounts[storeName] ?? 0) + 1;
        } catch (e) {
          errors.push(`${storeName}/${String(key)}: ${errText(e)}`);
        }
      }
      // Depois de puxar meta: aplica lápides (locais + remotas) nas stores locais.
      if (storeName === 'meta') {
        for (const tombEntity of Object.keys(tombstones)) {
          if (tombEntity === 'meta') continue;
          const targetStore = ENTITY_BY_STORE[tombEntity] as StoreName | undefined;
          if (!targetStore || !TABLE_BY_ENTITY[targetStore]) continue;
          const rows = tombstones[tombEntity] ?? {};
          for (const [id, deletedAt] of Object.entries(rows)) {
            try {
              const local = await ds.get<SyncedRecord>(targetStore, id);
              if (!local) continue;
              const localMs = Date.parse(local.updatedAt);
              const delMs = Date.parse(deletedAt);
              if (Number.isFinite(localMs) && Number.isFinite(delMs) && localMs > delMs) {
                removeTombstone(tombstones, tombEntity, id);
                tombstonesChanged = true;
              } else {
                await ds.remove(targetStore, id, { source: 'sync:pull' });
              }
            } catch (e) {
              errors.push(`${targetStore}/${id}: ${errText(e)}`);
            }
          }
          if (!tombstones[tombEntity] || Object.keys(tombstones[tombEntity]).length === 0) {
            delete tombstones[tombEntity];
          }
        }
      }
    }
    await flushRemoteDeletes();
    if (tombstonesChanged) {
      try {
        await writeTombstones(ds, tombstones);
      } catch (e) {
        errors.push(`tombstones: ${errText(e)}`);
      }
    }
    // Registros locais mais novos que a nuvem: sobem sozinhos (sem botão/ação manual).
    if (localNewer.length > 0) {
      try {
        await push(localNewer);
      } catch (e) {
        errors.push(`push local→nuvem: ${errText(e)}`);
      }
    }
    // Limpa a lista legada de conflitos manuais (não é mais usada).
    try {
      const legacy = await ds.meta.getKey(SYNC_CONFLICTS_KEY);
      if (Array.isArray(legacy?.value) && legacy.value.length > 0) {
        await ds.meta.setKey(SYNC_CONFLICTS_KEY, []);
      }
    } catch {
      /* best effort */
    }
    // ATENÇÃO: NÃO apagar local por ausência no remoto. Já causou perda de dados quando o
    // `deviceId` não era estável (registros do próprio usuário pareciam "de outro aparelho"
    // e eram removidos por não estarem na nuvem ainda). Exclusão propaga pelo `remove()`
    // (quem apaga manda o DELETE); o outro aparelho resolve no próximo push/pull do registro.
    //
    // Só CONTAMOS o que existe só aqui (diagnóstico): assim a UI avisa "toque em Enviar
    // este aparelho" quando a nuvem ainda não tem tudo o que este aparelho tem.
    const localOnlyCounts: Record<string, number> = {};
    const localOnly: Record<string, string[]> = {};
    for (const [storeName, remoteIds] of remoteIdsByStore) {
      if (storeName === 'meta') continue; // meta já é backfillado incondicionalmente no boot
      try {
        const keyPath = keyPathFor(storeName);
        const locals = await ds.list(storeName);
        const missing = locals
          .map((r) => r as Record<string, unknown>)
          .filter((r) => !isSeedDemoRecord(storeName, r))
          .map((r) => String(r[keyPath] ?? ''))
          .filter((id) => id && !remoteIds.has(id));
        if (missing.length > 0) {
          localOnlyCounts[storeName] = missing.length;
          localOnly[storeName] = missing;
        }
      } catch {
        /* store ainda não existe neste aparelho */
      }
    }
    if (errors.length > 0) {
      // Parcial: registra na UI/console, mas o que veio de bom já foi aplicado.
      ds.bus.emit(EVENTS.SYNC_ERROR, {
        phase: 'pull',
        message: `${errors.length} tabela(s)/registro(s) falharam: ${errors.slice(0, 4).join(' | ')}${errors.length > 4 ? ' …' : ''}`,
        retryable: true,
        attempt: 1,
      });
    }
    ds.bus.emit(EVENTS.SYNC_PULLED, {
      count: applied,
      entityCounts,
      durationMs: Date.now() - startedAt,
    });
    return { applied, conflicts, remoteCounts, emptyStores, localOnlyCounts, localOnly, errors };
  };

  const listConflicts = async (): Promise<SyncConflict[]> => {
    const rec = await ds.meta.getKey(SYNC_CONFLICTS_KEY);
    const v = rec?.value;
    return Array.isArray(v) ? (v as SyncConflict[]) : [];
  };

  const resolveConflictChoice = async (conflictId: string, choice: 'mine' | 'theirs'): Promise<boolean> => {
    const userId = await getUserId();
    const list = await listConflicts();
    const found = list.find((c) => c.id === conflictId);
    if (!found || !userId) return false;
    const store = ENTITY_BY_STORE[found.entityType] as StoreName | undefined;
    const table = store ? TABLE_BY_ENTITY[store] : undefined;
    if (!store || !table) return false;
    if (choice === 'theirs') {
      await ds.put(store, found.remote as unknown as SyncedRecord, { source: 'sync:pull', preserveMeta: true });
    } else {
      const { error } = await supabase
        .from(table)
        .upsert([{ ...camelToSnake(found.local), user_id: userId }], { onConflict: onConflictFor(table) });
      if (error) throw error;
    }
    await ds.meta.setKey(
      SYNC_CONFLICTS_KEY,
      list.filter((c) => c.id !== conflictId),
    );
    return true;
  };

  const subscribe = async (onRemoteChange: () => void): Promise<() => void> => {
    const userId = await getUserId();
    if (!userId) return () => undefined;
    // Escuta TODAS as tabelas sincronizadas (não só trades/transactions) — senão uma
    // mudança feita no celular (conta, meta, payout, prop…) não aparecia no PC sem reload.
    const tables = [...new Set(Object.values(TABLE_BY_ENTITY).filter((t): t is string => !!t))];
    let ch = supabase.channel('appdb-v3');
    for (const table of tables) {
      ch = ch.on('postgres_changes', { event: '*', schema: 'public', table }, () => onRemoteChange());
    }
    ch.subscribe();
    return () => {
      try {
        supabase.removeChannel(ch);
      } catch {
        /* noop */
      }
    };
  };

  /** Envia TODOS os registros locais (bypass da fila) — reparo de divergência. */
  const pushAll = async (): Promise<{ count: number; entityCounts: Record<string, number> }> => {
    const userId = await getUserId();
    if (!userId) return { count: 0, entityCounts: {} };
    const entityCounts: Record<string, number> = {};
    const failures: string[] = [];
    let count = 0;
    for (const [store, table] of Object.entries(TABLE_BY_ENTITY)) {
      if (!table) continue;
      const storeName = store as StoreName;
      let recs: Array<Record<string, unknown>> = [];
      try {
        recs = (await ds.list(storeName)) as unknown as Array<Record<string, unknown>>;
      } catch {
        continue;
      }
      const rows = recs
        .filter((r) => !(storeName === 'meta' && !isSyncedMetaKey(r.key)))
        .filter((r) => (storeName === 'meta' ? !isSeedDemoMeta(r) : !isSeedDemoRecord(storeName, r)))
        .map((r) => compactRow({ ...camelToSnake(r), user_id: userId }));
      // Mesmo agrupamento por conjunto de colunas do `push` (evita o NULL do PostgREST em
      // lotes que misturam formatos de registro). Cada grupo é fatiado em chunks de 200.
      for (const group of groupRowsByKeys(rows)) {
        for (let i = 0; i < group.length; i += 200) {
          const chunk = group.slice(i, i + 200);
          const { error } = await supabase.from(table).upsert(chunk, { onConflict: onConflictFor(table) });
          if (error) {
            if (table === 'app_meta') {
              // eslint-disable-next-line no-console
              console.warn('[sync] app_meta indisponível — rode 003_app_meta.sql:', errText(error));
              break;
            }
            console.error(`[sync] pushAll ${table}:`, errText(error));
            failures.push(`pushAll ${table}: ${errText(error)}`);
            break; // este grupo falhou; segue para o próximo grupo/tabela
          }
          count += chunk.length;
        }
      }
      if (rows.length) entityCounts[table] = rows.length;
    }
    if (failures.length > 0) {
      throw new Error(failures.join(' | '));
    }
    return { count, entityCounts };
  };

  return { push, pull, remove, removeMany, noteLocalDelete, pushAll, listConflicts, resolveConflictChoice, subscribe };
}

/** SyncEngine configurado com o push acima. */
export function makeSupabaseSyncEngine(supabaseSync: SupabaseSync) {
  return new SyncEngine({ push: supabaseSync.push });
}
