// Lápides de exclusão (tombstones) — garantem que um registro excluído em um
// aparelho não "ressuscite" no próximo pull e também seja removido nos outros.
//
// Vivem em `meta` (`sync:tombstones`) e sincronizam pelo app_meta como qualquer
// meta key (com merge por união no pull — nunca LWW que perca exclusões).
// Estrutura: { [entityType]: { [recordId]: deletedAtIso } }
//
// SUPABASE BOUNDARY fica em supabaseSync.ts; aqui só estrutura local.

import type { DataService } from './DataService';
import { nowIso } from './dateUtils';

export const TOMBSTONES_META_KEY = 'sync:tombstones';
export const MAX_TOMBSTONES = 5000;

export type TombstoneMap = Record<string, Record<string, string>>;

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function normalizeTombstones(value: unknown): TombstoneMap {
  if (!isObj(value)) return {};
  const out: TombstoneMap = {};
  for (const [entityType, rows] of Object.entries(value)) {
    if (!isObj(rows)) continue;
    const byId: Record<string, string> = {};
    for (const [id, at] of Object.entries(rows)) {
      if (typeof at !== 'string' || !at) continue;
      byId[String(id)] = at;
    }
    if (Object.keys(byId).length > 0) out[entityType] = byId;
  }
  return out;
}

/** União de dois mapas: para o mesmo id, mantém a data de exclusão mais recente. */
export function mergeTombstones(a: TombstoneMap, b: TombstoneMap): TombstoneMap {
  const out: TombstoneMap = {};
  for (const source of [a, b]) {
    for (const [entityType, rows] of Object.entries(source)) {
      const target = out[entityType] ?? (out[entityType] = {});
      for (const [id, at] of Object.entries(rows)) {
        const prev = target[id];
        if (!prev || String(at) > String(prev)) target[id] = at;
      }
    }
  }
  return pruneTombstones(out);
}

export function addTombstonesToMap(
  map: TombstoneMap,
  entityType: string,
  ids: string[],
  at: string = nowIso(),
): TombstoneMap {
  if (!entityType || entityType === 'meta') return map;
  const out: TombstoneMap = {};
  for (const [k, rows] of Object.entries(map)) out[k] = { ...rows };
  const rows = out[entityType] ?? (out[entityType] = {});
  for (const raw of ids) {
    const id = String(raw ?? '');
    if (!id) continue;
    const prev = rows[id];
    rows[id] = !prev || String(at) > prev ? at : prev;
  }
  if (Object.keys(rows).length === 0) delete out[entityType];
  return pruneTombstones(out);
}

export function tombstoneAt(map: TombstoneMap, entityType: string, id: string): string | undefined {
  return map[entityType]?.[String(id)];
}

export function removeTombstone(map: TombstoneMap, entityType: string, id: string): boolean {
  const rows = map[entityType];
  if (!rows || !(String(id) in rows)) return false;
  delete rows[String(id)];
  if (Object.keys(rows).length === 0) delete map[entityType];
  return true;
}

export function pruneTombstones(map: TombstoneMap, max: number = MAX_TOMBSTONES): TombstoneMap {
  const flat: Array<{ entityType: string; id: string; at: string }> = [];
  for (const [entityType, rows] of Object.entries(map)) {
    for (const [id, at] of Object.entries(rows)) flat.push({ entityType, id, at });
  }
  if (flat.length <= max) return map;
  flat.sort((x, y) => String(y.at).localeCompare(String(x.at)));
  const out: TombstoneMap = {};
  for (const { entityType, id, at } of flat.slice(0, max)) {
    (out[entityType] ?? (out[entityType] = {}))[id] = at;
  }
  return out;
}

export function tombstonesEqual(a: TombstoneMap, b: TombstoneMap): boolean {
  const ea = Object.entries(a).sort(([x], [y]) => x.localeCompare(y));
  const eb = Object.entries(b).sort(([x], [y]) => x.localeCompare(y));
  if (ea.length !== eb.length) return false;
  for (let i = 0; i < ea.length; i += 1) {
    if (ea[i][0] !== eb[i][0]) return false;
    const ra = ea[i][1];
    const rb = eb[i][1];
    const ka = Object.keys(ra).sort();
    const kb = Object.keys(rb).sort();
    if (ka.length !== kb.length) return false;
    for (let j = 0; j < ka.length; j += 1) {
      if (ka[j] !== kb[j] || ra[ka[j]] !== rb[ka[j]]) return false;
    }
  }
  return true;
}

export async function readTombstones(ds: DataService): Promise<TombstoneMap> {
  try {
    const rec = await ds.meta.getKey(TOMBSTONES_META_KEY);
    return normalizeTombstones(rec?.value);
  } catch {
    return {};
  }
}

export async function writeTombstones(ds: DataService, map: TombstoneMap): Promise<void> {
  await ds.meta.setKey(TOMBSTONES_META_KEY, map);
}
