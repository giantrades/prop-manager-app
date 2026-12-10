# News — curadoria de notícias (importância + dedupe)

> Objetivo: transformar feeds "bagunçados" (ex.: Financial Juice) em uma lista **curta e
> acionável**, destacando o que importa para macro/mercados/cripto/earnings.

## Como funciona

1. **Proxy** `netlify/functions/news.ts` busca feeds RSS (sem chave) em paralelo:
   Federal Reserve, CNBC (top/markets/economy), MarketWatch, CoinDesk, Yahoo Finance.
2. **Cliente** `packages/lib/db/news.ts` (`rankNews`):
   - **score** = palavras-chave (Fed, CPI, payroll, yields, tarifas, earnings, Nvidia…)
     + peso da fonte (Fed=4, Reuters/Bloomberg=3, CNBC/MarketWatch=2, CoinDesk/Yahoo=1)
     + recência (≤2h +2; ≤6h +1).
   - **importância** = `high` (score ≥8), `med` (≥5), `low`.
   - **tópicos** = macro / markets / crypto / earnings (derivados das keywords + fonte).
   - **dedupe** por título normalizado e URL (mantém o de maior score).
   - filtros: tópico, importância mínima, busca e limite.
3. **UI** `packages/ui/market/MacroNews.tsx` na aba **Macro → News**:
   chips de tópico, filtro de importância, busca, badge de importância, fonte/tempo/tópicos.

## Plugar o Financial Juice (ou outro feed)

O proxy aceita uma fonte extra **RSS** por env (server-side):

```text
NEWS_EXTRA_FEED=https://.../rss
NEWS_EXTRA_LABEL=Financial Juice
```

No Netlify: `netlify env:set NEWS_EXTRA_FEED "https://.../rss"` e
`netlify env:set NEWS_EXTRA_LABEL "Financial Juice"`.

Se o Financial Juice **não** tiver RSS, é preciso um pequeno adaptador que converta a API
dele para o formato do proxy:

```json
{ "at": "ISO", "items": [
  { "id": "hash", "title": "...", "url": "...", "source": "Financial Juice",
    "publishedAt": "ISO", "summary": "...", "topic": "markets" }
] }
```

> Se for API paga, a chave fica **no servidor** (Netlify env), nunca no cliente.

## Contrato do proxy (`/.netlify/functions/news`)

```json
{
  "at": "2026-10-23T12:00:00Z",
  "items": [
    { "id": "abc", "title": "Fed holds rates", "url": "https://...",
      "source": "Federal Reserve", "publishedAt": "2026-10-23T11:30:00Z",
      "summary": "FOMC statement...", "topic": "macro" }
  ],
  "sources": [{ "id": "fed", "label": "Federal Reserve", "ok": true, "count": 12 }],
  "errors": []
}
```

- Cache CDN 120s; o cliente também guarda 5 min (`news:cache:v1`) para offline.
- Em falha total: `502` → o app mostra cache/“indisponível”.

## Limitações

- Fontes RSS têm latência e cobertura variável; não há SLA nem paywall.
- A curadoria é **heurística** (keywords/fonte/recência) — não é análise editorial.
- Para notícia em tempo real com SLA, usar provedor premium (Benzinga/Polygon News) e
  trocar o proxy mantendo o mesmo contrato.
