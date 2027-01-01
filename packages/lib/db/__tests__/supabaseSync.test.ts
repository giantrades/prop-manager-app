import { describe, it, expect } from 'vitest';
import { MemoryDbAdapter, createMemoryBackend } from '../adapter';
import { DataService } from '../DataService';
import { EventBus } from '../events';
import { camelToSnake, snakeToCamel, createSupabaseSync, isSyncedMetaKey, groupRowsByKeys } from '../supabaseSync';

function makeDs() {
  const adapter = new MemoryDbAdapter(createMemoryBackend());
  const bus = new EventBus();
  const ds = new DataService({ adapter, deviceId: 'dev-sync', bus, channel: null });
  return { ds };
}

// Mock de supabase `from` que captura upsert/select.
function mockSupabase() {
  const calls: {
    upsert: Array<{ table: string; rows: unknown[]; onConflict?: string }>;
    select: Array<{ table: string; from: number; to: number }>;
    deletes: Array<{ table: string; filters: Array<[string, unknown]> }>;
    selectResults?: Record<string, unknown[]>;
    selectErrors?: Record<string, unknown>;
    subscribedTables: string[];
  } = { upsert: [], select: [], deletes: [], subscribedTables: [] };
  const make = (table: string) => ({
    upsert: async (rows: unknown[], opts?: { onConflict?: string }) => {
      calls.upsert.push({ table, rows, onConflict: opts?.onConflict });
      return { error: null };
    },
    delete: () => ({
      eq: (k1: string, v1: unknown) => ({
        eq: async (k2: string, v2: unknown) => {
          calls.deletes.push({ table, filters: [[k1, v1], [k2, v2]] });
          return { error: null };
        },
        in: async (k2: string, v2: unknown) => {
          calls.deletes.push({ table, filters: [[k1, v1], [k2, v2]] });
          return { error: null };
        },
      }),
    }),
    select: () => ({
      eq: (_k: string, _v: unknown) => ({
        // O client REAL do supabase resolve pra `{ data, error }` (não pra array).
        range: async (from: number, to: number) => {
          calls.select.push({ table, from, to });
          const error = calls.selectErrors?.[table] ?? null;
          return { data: error ? null : (calls.selectResults?.[table] ?? []), error };
        },
      }),
    }),
  });
  const channel = (_name: string) => {
    const ch: any = {
      on: (_evt: string, filter: { table: string }, _cb: () => void) => {
        calls.subscribedTables.push(filter.table);
        return ch;
      },
      subscribe: () => ch,
    };
    return ch;
  };
  const supabase = { from: make, channel, removeChannel: () => undefined };
  return { supabase, calls };
}

/** Mock com resultados de select pré-carregados por tabela. */
function mockSupabaseWith(selectResults: Record<string, unknown[]>) {
  const m = mockSupabase();
  m.calls.selectResults = selectResults;
  return m;
}

describe('Fase 6/7 — supabaseSync (borda snake_case)', () => {
  it('camelToSnake converte chaves de topo (valores preservados)', () => {
    const out = camelToSnake({ accountId: 'a', defaultWeight: 2, payoutRules: { feePct: 0.2 } });
    expect(out.account_id).toBe('a');
    expect(out.default_weight).toBe(2);
    // objeto interno (JSONB) preserva camelCase
    expect(out.payout_rules).toEqual({ feePct: 0.2 });
  });

  it('snakeToCamel converte e remove user_id (borda)', () => {
    const out = snakeToCamel({ id: 'x', user_id: 'u', default_weight: 2, updated_at: 't' });
    expect(out.id).toBe('x');
    expect(out.defaultWeight).toBe(2);
    expect(out.updatedAt).toBe('t');
    expect('user_id' in out).toBe(false);
  });

  it('camelToSnake/snakeToCamel tratam acrônimos DD (maxDD → max_dd, não max_d_d)', () => {
    expect(camelToSnake({ maxDD: 0.1, trailingDD: 0.08, dailyDD: 0.05 })).toEqual({
      max_dd: 0.1,
      trailing_dd: 0.08,
      daily_dd: 0.05,
    });
    expect(snakeToCamel({ max_dd: 0.1, trailing_dd: 0.08, daily_dd: 0.05 })).toEqual({
      maxDD: 0.1,
      trailingDD: 0.08,
      dailyDD: 0.05,
    });
  });

  it('push de prop_extensions usa onConflict account_id e coluna daily_dd', async () => {
    const { ds } = makeDs();
    const { supabase, calls } = mockSupabase();
    const sync = createSupabaseSync(supabase as any, ds, async () => 'user-1');
    await sync.push([
      {
        entityType: 'prop_extension',
        record: {
          accountId: 'a1', nominalSize: 100000, maxDD: 0.1, trailingDD: 0.08,
          dailyDD: 0.05, updatedAt: 't', deviceId: 'd', version: 1,
        } as any,
      },
    ]);
    expect(calls.upsert).toHaveLength(1);
    expect(calls.upsert[0].table).toBe('prop_extensions');
    expect(calls.upsert[0].onConflict).toBe('account_id');
    const row = calls.upsert[0].rows[0] as Record<string, unknown>;
    expect(row.account_id).toBe('a1');
    expect(row.daily_dd).toBe(0.05);
    expect('daily_d_d' in row).toBe(false);
  });

  it('push agrupa por tabela e injeta user_id', async () => {
    const { ds } = makeDs();
    const { supabase, calls } = mockSupabase();
    const sync = createSupabaseSync(supabase as any, ds, async () => 'user-1');
    const result = await sync.push([
      { entityType: 'account', record: { id: 'a1', kind: 'wallet', name: 'Wise', updatedAt: 't', deviceId: 'd', version: 0 } as any },
      { entityType: 'account', record: { id: 'a2', kind: 'bank', name: 'C6', updatedAt: 't', deviceId: 'd', version: 0 } as any },
    ]);
    expect(result.count).toBe(2);
    expect(calls.upsert).toHaveLength(1);
    expect(calls.upsert[0].table).toBe('accounts');
    expect(calls.upsert[0].rows).toHaveLength(2);
    const r0 = calls.upsert[0].rows[0] as Record<string, unknown>;
    expect(r0.user_id).toBe('user-1');
    expect(r0.kind).toBe('wallet');
  });

  it('push de strategy/robot/strategy_rule grava nas tabelas corretas em snake_case', async () => {
    const { ds } = makeDs();
    const { supabase, calls } = mockSupabase();
    const sync = createSupabaseSync(supabase as any, ds, async () => 'user-1');
    await sync.push([
      {
        entityType: 'strategy',
        record: {
          id: 'st-1', name: 'Rompimento', symbols: ['/MGCG27:XCEC'], tags: ['scalp'],
          aiReportedMetrics: { avgR: 0.4 }, createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z', deviceId: 'dev', version: 1,
        } as any,
      },
      {
        entityType: 'robot',
        record: {
          id: 'rb-1', name: 'Robô 1', strategyId: 'st-1', capital: 1000,
          maxRiskPerTradePct: 0.5, maxDailyLossPct: 2, createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z', deviceId: 'dev', version: 1,
        } as any,
      },
      {
        entityType: 'strategy_rule',
        record: {
          id: 'rule-1', strategyId: 'st-1', ruleVersion: 'v1', status: 'validated',
          source: 'ai_import', spec: { entry: { direction: 'long', conditions: ['c1'] } },
          createdAt: '2026-01-01T00:00:00Z', approvedAt: '2026-01-01T01:00:00Z',
          updatedAt: '2026-01-01T01:00:00Z', deviceId: 'dev', version: 1,
        } as any,
      },
    ]);
    const byTable = Object.fromEntries(calls.upsert.map((c) => [c.table, c.rows[0] as Record<string, unknown>]));
    expect(byTable.strategies.id).toBe('st-1');
    expect(byTable.strategies.ai_reported_metrics).toEqual({ avgR: 0.4 });
    expect(byTable.robots.strategy_id).toBe('st-1');
    expect(byTable.robots.max_risk_per_trade_pct).toBe(0.5);
    expect(byTable.strategy_rules.rule_version).toBe('v1');
    expect(byTable.strategy_rules.spec).toEqual({ entry: { direction: 'long', conditions: ['c1'] } });
  });

  it('push de option_leg/option_template grava nas tabelas corretas em snake_case', async () => {
    const { ds } = makeDs();
    const { supabase, calls } = mockSupabase();
    const sync = createSupabaseSync(supabase as any, ds, async () => 'user-1');
    await sync.push([
      {
        entityType: 'option_leg',
        record: {
          id: 'leg-1', accountId: 'acc-1', underlying: 'AAPL', symbol: 'AAPL C200',
          right: 'call', strike: 200, expiry: '2026-12-18', qty: 1, multiplier: 100,
          entryPrice: 5.2, entryDatetime: '2026-01-01T10:00:00Z', fees: 1,
          greeksEntry: { delta: 0.4 }, groupId: 'grp-1', source: 'manual', tags: ['income'],
          updatedAt: '2026-01-01T10:00:00Z', deviceId: 'dev', version: 1,
        } as any,
      },
      {
        entityType: 'option_template',
        record: {
          id: 'tpl-1', name: 'Meu spread', category: 'up',
          legs: [{ right: 'call', qty: 1, strikeOffset: 'atm' }], description: 'custom',
          updatedAt: '2026-01-01T10:00:00Z', deviceId: 'dev', version: 1,
        } as any,
      },
    ]);
    const byTable = Object.fromEntries(calls.upsert.map((c) => [c.table, c.rows[0] as Record<string, unknown>]));
    expect(byTable.option_legs.account_id).toBe('acc-1');
    expect(byTable.option_legs.entry_price).toBe(5.2);
    expect(byTable.option_legs.greeks_entry).toEqual({ delta: 0.4 });
    expect(byTable.option_templates.legs).toEqual([{ right: 'call', qty: 1, strikeOffset: 'atm' }]);
  });

  it('meta sincroniza por denylist: dados do usuário sobem, estado do device não', async () => {
    const { ds } = makeDs();
    const { supabase, calls } = mockSupabase();
    const sync = createSupabaseSync(supabase as any, ds, async () => 'user-1');
    await sync.push([
      { entityType: 'meta', record: { id: 'meta:expense:categories', key: 'expense:categories', value: [], updatedAt: 't', deviceId: 'd', version: 0 } as any },
      { entityType: 'meta', record: { id: 'meta:firms:registry', key: 'firms:registry', value: [], updatedAt: 't', deviceId: 'd', version: 0 } as any },
      { entityType: 'meta', record: { id: 'meta:sync:conflicts', key: 'sync:conflicts', value: [], updatedAt: 't', deviceId: 'd', version: 0 } as any },
    ]);
    expect(isSyncedMetaKey('expense:categories')).toBe(true);
    expect(isSyncedMetaKey('firms:registry')).toBe(true);
    expect(isSyncedMetaKey('bridge:connectionFirms')).toBe(true);
    expect(isSyncedMetaKey('sync:conflicts')).toBe(false);
    expect(isSyncedMetaKey('qt:lastSync')).toBe(false);
    expect(isSyncedMetaKey('bridge:quantower:lastSync')).toBe(false);
    expect(calls.upsert).toHaveLength(1);
    expect(calls.upsert[0].table).toBe('app_meta');
    expect(calls.upsert[0].rows).toHaveLength(2);
  });

  it('subscribe assina TODAS as tabelas sincronizadas (não só trades/transactions)', async () => {
    const { ds } = makeDs();
    const { supabase, calls } = mockSupabase();
    const sync = createSupabaseSync(supabase as any, ds, async () => 'user-1');
    await sync.subscribe(() => {});
    expect(calls.subscribedTables).toContain('trades');
    expect(calls.subscribedTables).toContain('transactions');
    expect(calls.subscribedTables).toContain('accounts');
    expect(calls.subscribedTables).toContain('prop_extensions');
    expect(calls.subscribedTables).toContain('goals');
    expect(calls.subscribedTables).toContain('app_meta');
    // sem duplicatas
    expect(new Set(calls.subscribedTables).size).toBe(calls.subscribedTables.length);
  });

  it('push é no-op sem usuário logado', async () => {
    const { ds } = makeDs();
    const { supabase, calls } = mockSupabase();
    const sync = createSupabaseSync(supabase as any, ds, async () => null);
    const result = await sync.push([
      { entityType: 'account', record: { id: 'a1', kind: 'wallet', name: 'Wise', updatedAt: 't', deviceId: 'd', version: 0 } as any },
    ]);
    expect(result.count).toBe(0);
    expect(calls.upsert).toHaveLength(0);
  });

  it('pull lê a resposta { data } do supabase e grava no DataService (remove user_id)', async () => {
    const { ds } = makeDs();
    const { supabase, calls } = mockSupabase();
    calls.selectResults = {
      accounts: [
        { id: 'a1', user_id: 'u1', kind: 'wallet', name: 'Wise', default_weight: 1, hidden: false, currency: 'USD', updated_at: 't', device_id: 'd', version: 0 },
      ],
    };
    const sync = createSupabaseSync(supabase as any, ds, async () => 'user-1');
    await sync.pull();
    const accounts = await ds.accounts.list();
    expect(accounts).toHaveLength(1);
    expect(accounts[0].kind).toBe('wallet');
    expect(accounts[0].defaultWeight).toBe(1);
    expect('user_id' in accounts[0]).toBe(false);
  });

  it('pull NÃO aborta quando uma tabela falha — as demais são aplicadas', async () => {
    const { ds } = makeDs();
    const { supabase, calls } = mockSupabase();
    calls.selectErrors = { accounts: { message: 'relation "accounts" does not exist', code: '42P01' } };
    calls.selectResults = {
      trades: [
        {
          id: 'tr1', user_id: 'u1', account_id: 'a1', symbol: 'ES', direction: 'long',
          quantity: 1, entry_price: 5000, exit_price: 5010, net_pnl: 10, updated_at: 't',
          device_id: 'd', version: 0,
        },
      ],
    };
    const sync = createSupabaseSync(supabase as any, ds, async () => 'user-1');
    const res = await sync.pull();
    expect(res.errors.some((e) => e.includes('accounts'))).toBe(true);
    expect(res.applied).toBeGreaterThanOrEqual(1);
    expect(await ds.trades.list()).toHaveLength(1);
  });

  it('demo NUNCA sobe para a nuvem (push ignora ids do seed)', async () => {
    const { ds } = makeDs();
    const { supabase, calls } = mockSupabase();
    const sync = createSupabaseSync(supabase as any, ds, async () => 'user-1');
    const result = await sync.push([
      { entityType: 'account', record: { id: 'acct-xp', kind: 'investment', name: 'XP', updatedAt: 't', deviceId: 'd', version: 0 } as any },
      { entityType: 'trade', record: { id: 'trade-demo-0', symbol: 'EURUSD', updatedAt: 't', deviceId: 'd', version: 0 } as any },
      { entityType: 'position', record: { id: 'pos-btc', symbol: 'BTC', updatedAt: 't', deviceId: 'd', version: 0 } as any },
      { entityType: 'account', record: { id: 'acct-user', kind: 'bank', name: 'Meu', updatedAt: 't', deviceId: 'd', version: 0 } as any },
    ]);
    expect(result.count).toBe(1);
    expect(calls.upsert).toHaveLength(1);
    expect((calls.upsert[0].rows[0] as Record<string, unknown>).id).toBe('acct-user');
  });

  it('pull apaga no remoto e NÃO aplica dados demo que já poluíram a nuvem', async () => {
    const { ds } = makeDs();
    const { supabase, calls } = mockSupabase();
    calls.selectResults = {
      accounts: [
        { id: 'acct-xp', user_id: 'u1', kind: 'investment', name: 'XP', updated_at: 't', device_id: 'd', version: 1 },
        { id: 'acct-user', user_id: 'u1', kind: 'bank', name: 'Meu', updated_at: 't', device_id: 'd', version: 1 },
      ],
      positions: [
        { id: 'pos-btc', user_id: 'u1', account_id: 'acct-binance', symbol: 'BTC', updated_at: 't', device_id: 'd', version: 1 },
      ],
    };
    const sync = createSupabaseSync(supabase as any, ds, async () => 'user-1');
    const res = await sync.pull();
    expect((await ds.accounts.list()).map((a) => a.id)).toEqual(['acct-user']);
    expect(await ds.positions.list()).toHaveLength(0);
    expect(calls.deletes).toEqual(expect.arrayContaining([
      expect.objectContaining({ table: 'accounts', filters: expect.arrayContaining([['id', 'acct-xp']]) }),
      expect.objectContaining({ table: 'positions', filters: expect.arrayContaining([['id', 'pos-btc']]) }),
    ]));
    expect(res.remoteCounts.accounts).toBe(2);
  });

  it('pull reporta emptyStores (nuvem vazia → backfill do aparelho)', async () => {
    const { ds } = makeDs();
    const { supabase, calls } = mockSupabase();
    calls.selectResults = {
      accounts: [
        { id: 'a1', user_id: 'u1', kind: 'wallet', name: 'Wise', updated_at: 't', device_id: 'd', version: 0 },
      ],
    };
    // Registro que só existe neste aparelho (nunca subiu) vira diagnóstico p/ UI.
    await ds.put('accounts', {
      id: 'local-only', kind: 'wallet', name: 'Local', updatedAt: 't', deviceId: 'd', version: 0,
    } as any, { source: 'test' });
    const sync = createSupabaseSync(supabase as any, ds, async () => 'user-1');
    const res = await sync.pull();
    expect(res.emptyStores).toContain('trades');
    expect(res.emptyStores).not.toContain('accounts');
    expect(res.remoteCounts.accounts).toBe(1);
    expect(res.localOnlyCounts.accounts).toBe(1);
    expect(res.localOnly.accounts).toContain('local-only');
    expect(res.localOnly.accounts).not.toContain('a1');
  });

  it('pull aplica automaticamente o registro remoto mais recente (sem conflito manual)', async () => {
    const adapter = new MemoryDbAdapter(createMemoryBackend());
    const bus = new EventBus();
    const ds = new DataService({ adapter, deviceId: 'dev-sync', bus, channel: null });
    // Seed direto no adapter (sem carimbo) para controlar updatedAt/deviceId.
    await adapter.put('transactions', {
      id: 't1', accountId: 'w', kind: 'payout_in', amount: 1000, currency: 'USD',
      date: '2026-01-02T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z', deviceId: 'dev-A', version: 1,
    });
    const { supabase } = mockSupabaseWith({
      transactions: [
        {
          id: 't1', user_id: 'u1', account_id: 'w', kind: 'payout_in', amount: 2000,
          currency: 'USD', date: '2026-01-03T00:00:00Z', updated_at: '2026-01-03T00:00:00Z',
          device_id: 'dev-B', version: 1,
        },
      ],
    });
    const sync = createSupabaseSync(supabase as any, ds, async () => 'user-1');
    const res = await sync.pull();
    expect(res.conflicts).toBe(0);
    const t = await ds.transactions.get('t1');
    expect(t?.amount).toBe(2000);
    // Metadados do remoto preservados (não re-carimba → não gera ping-pong).
    expect(t?.updatedAt).toBe('2026-01-03T00:00:00Z');
    expect(t?.deviceId).toBe('dev-B');
    expect(await sync.listConflicts()).toHaveLength(0);
  });

  it('pull mantém o local mais recente e envia para a nuvem automaticamente', async () => {
    const adapter = new MemoryDbAdapter(createMemoryBackend());
    const bus = new EventBus();
    const ds = new DataService({ adapter, deviceId: 'dev-sync', bus, channel: null });
    await adapter.put('transactions', {
      id: 't1', accountId: 'w', kind: 'payout_in', amount: 1000, currency: 'USD',
      date: '2026-01-03T00:00:00Z', updatedAt: '2026-01-03T00:00:00Z', deviceId: 'dev-A', version: 1,
    });
    const { supabase, calls } = mockSupabaseWith({
      transactions: [
        {
          id: 't1', user_id: 'u1', account_id: 'w', kind: 'payout_in', amount: 2000,
          currency: 'USD', date: '2026-01-02T00:00:00Z', updated_at: '2026-01-02T00:00:00Z',
          device_id: 'dev-B', version: 1,
        },
      ],
    });
    const sync = createSupabaseSync(supabase as any, ds, async () => 'user-1');
    const res = await sync.pull();
    expect(res.conflicts).toBe(0);
    expect((await ds.transactions.get('t1'))?.amount).toBe(1000);
    const up = calls.upsert.find((u) => u.table === 'transactions');
    expect(up).toBeDefined();
    expect((up!.rows[0] as Record<string, unknown>).amount).toBe(1000);
    expect(await sync.listConflicts()).toHaveLength(0);
  });

  it('exclusão local (lápide) não é ressuscitada pelo pull e apaga no remoto', async () => {
    const { ds } = makeDs();
    const { supabase, calls } = mockSupabaseWith({
      transactions: [
        {
          id: 't1', user_id: 'u1', account_id: 'w', kind: 'payout_in', amount: 1000,
          currency: 'USD', date: '2026-01-02T00:00:00Z', updated_at: '2026-01-02T00:00:00Z',
          device_id: 'dev-B', version: 1,
        },
      ],
    });
    const sync = createSupabaseSync(supabase as any, ds, async () => 'user-1');
    sync.noteLocalDelete('transaction', ['t1']);
    const res = await sync.pull();
    expect(res.conflicts).toBe(0);
    expect(await ds.transactions.list()).toHaveLength(0);
    expect(calls.deletes.some((d) => d.table === 'transactions')).toBe(true);
    expect(calls.upsert.filter((u) => u.table === 'transactions')).toHaveLength(0);
  });

  it('lápide vinda de outro aparelho remove o registro local no pull', async () => {
    const adapter = new MemoryDbAdapter(createMemoryBackend());
    const bus = new EventBus();
    const ds = new DataService({ adapter, deviceId: 'dev-sync', bus, channel: null });
    await adapter.put('transactions', {
      id: 't1', accountId: 'w', kind: 'payout_in', amount: 1000, currency: 'USD',
      date: '2026-01-02T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z', deviceId: 'dev-A', version: 1,
    });
    const { supabase, calls } = mockSupabaseWith({
      app_meta: [
        {
          id: 'meta:sync:tombstones', user_id: 'u1', key: 'sync:tombstones',
          value: { transaction: { t1: '2026-02-01T00:00:00Z' } },
          updated_at: '2026-02-01T00:00:00Z', device_id: 'dev-B', version: 1,
        },
      ],
      transactions: [
        {
          id: 't1', user_id: 'u1', account_id: 'w', kind: 'payout_in', amount: 1000,
          currency: 'USD', date: '2026-01-02T00:00:00Z', updated_at: '2026-01-02T00:00:00Z',
          device_id: 'dev-A', version: 1,
        },
      ],
    });
    const sync = createSupabaseSync(supabase as any, ds, async () => 'user-1');
    await sync.pull();
    expect(await ds.transactions.list()).toHaveLength(0);
    expect(calls.deletes.some((d) => d.table === 'transactions')).toBe(true);
  });

  it("resolveConflictChoice legado aplica a nuvem e sobe o local", async () => {
    const adapter = new MemoryDbAdapter(createMemoryBackend());
    const bus = new EventBus();
    const ds = new DataService({ adapter, deviceId: 'dev-sync', bus, channel: null });
    await adapter.put('transactions', {
      id: 't1', accountId: 'w', kind: 'payout_in', amount: 1000, currency: 'USD',
      date: '2026-01-02T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z', deviceId: 'dev-A', version: 1,
    });
    const { supabase, calls } = mockSupabaseWith({});
    const sync = createSupabaseSync(supabase as any, ds, async () => 'user-1');
    const remote = {
      id: 't1', accountId: 'w', kind: 'payout_in', amount: 2000, currency: 'USD',
      date: '2026-01-03T00:00:00Z', updatedAt: '2026-01-03T00:00:00Z', deviceId: 'dev-B', version: 1,
    };
    const local = {
      id: 't1', accountId: 'w', kind: 'payout_in', amount: 1000, currency: 'USD',
      date: '2026-01-02T00:00:00Z', updatedAt: '2026-01-02T00:00:00Z', deviceId: 'dev-A', version: 1,
    };
    await ds.meta.setKey('sync:conflicts', [
      { id: 'transaction:t1', entityType: 'transaction', recordId: 't1', fields: ['amount'], local, remote, detectedAt: 't' },
    ]);
    expect(await sync.resolveConflictChoice('transaction:t1', 'theirs')).toBe(true);
    expect((await ds.transactions.get('t1'))?.amount).toBe(2000);
    expect(await sync.listConflicts()).toHaveLength(0);

    await adapter.put('transactions', local);
    await ds.meta.setKey('sync:conflicts', [
      { id: 'transaction:t1', entityType: 'transaction', recordId: 't1', fields: ['amount'], local, remote, detectedAt: 't' },
    ]);
    expect(await sync.resolveConflictChoice('transaction:t1', 'mine')).toBe(true);
    const up = calls.upsert.find((u) => u.table === 'transactions');
    expect(up).toBeDefined();
    expect((up!.rows[0] as Record<string, unknown>).amount).toBe(1000);
    expect(await sync.listConflicts()).toHaveLength(0);
  });

  it('push não aborta as demais tabelas quando uma falha (não derruba o lote inteiro)', async () => {
    const { ds } = makeDs();
    const upserts: string[] = [];
    const supabase = {
      from: (table: string) => ({
        upsert: async () => {
          upserts.push(table);
          if (table === 'accounts') {
            return { error: { message: 'null value in column "disabled"', code: '23502' } };
          }
          return { error: null };
        },
      }),
      channel: () => ({ on: () => undefined, subscribe: () => undefined }),
      removeChannel: () => undefined,
    };
    const sync = createSupabaseSync(supabase as any, ds, async () => 'user-1');
    await expect(
      sync.push([
        { entityType: 'account', record: { id: 'a1', kind: 'prop', name: 'X', updatedAt: 't', deviceId: 'd', version: 0 } as any },
        { entityType: 'trade', record: { id: 't1', symbol: 'XAUUSD', direction: 'long', updatedAt: 't', deviceId: 'd', version: 0 } as any },
      ]),
    ).rejects.toThrow(/accounts/);
    // a tabela que veio DEPOIS da que falhou ainda foi tentada (antes era abortada)
    expect(upserts).toContain('accounts');
    expect(upserts).toContain('trades');
  });

  it('groupRowsByKeys separa por conjunto de colunas', () => {
    const groups = groupRowsByKeys([
      { id: 'a', disabled: false },
      { id: 'b' },
      { id: 'c', disabled: true },
    ]);
    expect(groups).toHaveLength(2);
    const sizes = groups.map((g) => g.length).sort();
    expect(sizes).toEqual([1, 2]); // {id,b} {id,disabled}
  });

  it('push separa linhas por conjunto de colunas (evita NULL do PostgREST em coluna com default)', async () => {
    const { ds } = makeDs();
    const upserts: Array<{ table: string; rows: Array<Record<string, unknown>> }> = [];
    const supabase = {
      from: (table: string) => ({
        upsert: async (rows: Array<Record<string, unknown>>) => { upserts.push({ table, rows }); return { error: null }; },
      }),
      channel: () => ({ on: () => undefined, subscribe: () => undefined }),
      removeChannel: () => undefined,
    };
    const sync = createSupabaseSync(supabase as any, ds, async () => 'user-1');
    await sync.push([
      { entityType: 'account', record: { id: 'a1', kind: 'prop', name: 'A', disabled: false, updatedAt: 't', deviceId: 'd', version: 0 } as any },
      { entityType: 'account', record: { id: 'a2', kind: 'prop', name: 'B', updatedAt: 't', deviceId: 'd', version: 0 } as any },
    ]);
    // a conta sem `disabled` vai num upsert SEPARADO, sem a coluna `disabled` (usa o DEFAULT)
    expect(upserts).toHaveLength(2);
    const without = upserts.find((u) => u.rows.every((r) => !('disabled' in r)));
    const withDisabled = upserts.find((u) => u.rows.some((r) => 'disabled' in r));
    expect(without).toBeDefined();
    expect(without!.rows).toHaveLength(1);
    expect(withDisabled).toBeDefined();
    expect(withDisabled!.rows).toHaveLength(1);
  });
});
