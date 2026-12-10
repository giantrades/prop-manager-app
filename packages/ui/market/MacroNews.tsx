// MACRO — News curada. Lista priorizada por importância (keywords + fonte + recência).
import React, { useEffect } from 'react';
import { RefreshCw } from 'lucide-react';
import { injectMarketStyles } from './marketUi';
import { NEWS_TOPICS, type NewsFilters, type NewsImportance, type NewsItem } from '@apps/lib/db';

const IMP_CLASS: Record<NewsImportance, string> = { high: 'mk-imp-high', med: 'mk-imp-med', low: 'mk-imp-low' };
const IMP_LABEL: Record<NewsImportance, string> = { high: 'Alta', med: 'Média', low: 'Baixa' };

function ago(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '—';
  const min = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (min < 1) return 'agora';
  if (min < 60) return `${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} h`;
  const d = Math.round(h / 24);
  return `${d} d`;
}

interface MacroNewsProps {
  items: NewsItem[];
  filters: NewsFilters;
  onChange: (next: NewsFilters) => void;
  at?: string | null;
  loading?: boolean;
  status?: 'ok' | 'offline';
  error?: string | null;
  onRefresh?: () => void;
}

export default function MacroNews({
  items, filters, onChange, at, loading = false, status = 'ok', error = null, onRefresh,
}: MacroNewsProps) {
  useEffect(() => { injectMarketStyles(); }, []);
  const set = <K extends keyof NewsFilters>(key: K, value: NewsFilters[K]) => onChange({ ...filters, [key]: value });

  return (
    <div className="mk-page">
      <div className="mk-toolbar">
        <span className="mk-status">
          <span className={`mk-live-dot${status === 'offline' ? ' stale' : ''}`} aria-hidden="true" />
          {status === 'offline' ? 'Notícias em cache' : `News · ${items.length} itens`}
        </span>
        {at && <span className="mk-status">atualizado {new Date(at).toLocaleTimeString('pt-BR')}</span>}
        <span className="mk-toolbar-spacer" />
        {onRefresh && (
          <button type="button" className="mk-btn" onClick={onRefresh} disabled={loading} aria-busy={loading}>
            <RefreshCw size={14} /> {loading ? 'Atualizando…' : 'Atualizar'}
          </button>
        )}
      </div>

      {error && <div className="cmd-warn" role="alert">Feed de notícias indisponível ({error}). Mostrando cache quando houver.</div>}

      <div className="mk-presets" role="group" aria-label="Tópicos de notícias">
        {NEWS_TOPICS.map((t) => (
          <button
            key={t.id}
            type="button"
            className={`mk-btn${filters.topic === t.id ? ' is-active' : ''}`}
            onClick={() => set('topic', t.id)}
            aria-pressed={filters.topic === t.id}
          >
            {t.label}
          </button>
        ))}
      </div>

      <div className="mk-filters" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}>
        <label className="mk-field">
          <span className="mk-field-label">Importância</span>
          <select className="mk-select" value={filters.min} onChange={(e) => set('min', e.target.value as NewsFilters['min'])}>
            <option value="all">Todas</option>
            <option value="med">Média ou alta</option>
            <option value="high">Somente alta</option>
          </select>
        </label>
        <label className="mk-field">
          <span className="mk-field-label">Buscar</span>
          <input className="mk-input" type="search" placeholder="palavra-chave" value={filters.query} onChange={(e) => set('query', e.target.value)} />
        </label>
      </div>

      {items.length === 0 ? (
        <div className="mk-empty">Nenhuma notícia atende aos filtros.</div>
      ) : (
        <section className="mk-group" aria-label="Notícias">
          <div className="mk-news">
            {items.map((n) => (
              <article key={n.id} className="mk-news-item">
                <span className={`mk-imp ${IMP_CLASS[n.importance]}`}>{IMP_LABEL[n.importance]}</span>
                <div className="mk-news-body">
                  <a className="mk-news-title" href={n.url} target="_blank" rel="noopener noreferrer">{n.title}</a>
                  {n.summary && <p className="mk-news-summary">{n.summary}</p>}
                  <div className="mk-news-meta">
                    <span>{n.source}</span>
                    <span aria-hidden="true">·</span>
                    <span>{ago(n.publishedAt)}</span>
                    {n.topics.length > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{n.topics.join(', ')}</span>
                      </>
                    )}
                  </div>
                </div>
              </article>
            ))}
          </div>
        </section>
      )}

      <p className="mk-subtitle" style={{ marginTop: 10 }}>
        Curadoria automática por palavras-chave, fonte e recência (não é recomendação).
        Dá para plugar o Financial Juice como fonte extra no proxy (`NEWS_EXTRA_FEED`).
      </p>
    </div>
  );
}
