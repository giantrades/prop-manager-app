# Feeds — mapa completo (status, custo, o que preciso de você)

> Legenda: **✅ pronto (sem chave)** · **🟡 pronto best-effort (sem chave, pode falhar)** ·
> **⛔ falta** · **💎 premium recomendado para produção/SLA**.
>
> Regra do app: **nada de dado inventado**. Sem feed, a tela mostra “aguardando/indisponível”.

## 1. Matriz por área

| Área | Alimenta | Fonte atual | Chave? | Status | Qualidade | Alternativa premium |
|---|---|---|---|---|---|---|
| Ações BR (B3) | Portfolio, quotes | Brapi (`priceService`) | token opcional | ✅ (limite grátis) | boa | 💎 B3 UP2DATA, Cedro, Bolsai, TradingView |
| Ações/ETFs/índices US | Market, Scanner | Yahoo chart (proxy `yahoo-quote`) | não | ✅ | 15 min delay | 💎 Polygon, Twelve Data, Finnhub, IEX |
| Crypto | Crypto/Market | Yahoo `BTC-USD` + CoinGecko (`priceService`) | não | ✅ | boa | 💎 CoinGecko Pro, Kaiko, Amberdata |
| Juros (yields US) | Macro | Yahoo `^IRX/^FVX/^TNX/^TYX` | não | ✅ | boa | 💎 FRED (oficial, grátis), Refinitiv |
| Liquidez macro (WALCL/RRP/TGA) | Macro | — | não | ⛔ (self via FRED CSV) | alta (oficial) | Trading Economics |
| Calendário econômico | Macro Events | `economicCalendar.ts` | não | ✅ | média | 💎 Trading Economics, FMP, Finnhub |
| Fundamentos + earnings | Scanner | **Yahoo v7 (novo proxy)** | não | 🟡 best-effort | média | 💎 FMP, Finnhub, Polygon, FactSet |
| Estimates/surpresas de earnings | Scanner | — | — | ⛔ | — | 💎 FMP, Finnhub, Zacks |
| Options chain / gregas / OI (dealer gamma) | Live/Options | — | — | ⛔ | — | 💎 ORATS, Polygon Options, CBOE, Tradier/IBKR |
| COT / positioning | Macro | — | não | ⛔ (self via CFTC CSV) | alta (oficial) | 💎 Nasdaq Data Link |
| Notícias | Macro → News | `news.ts` + RSS (proxy) | não | ✅ curada (importância/dedupe) | média | 💎 Benzinga, Polygon News |
| SEC (fundamentos oficiais US) | Scanner | — | não | ⛔ (self via EDGAR) | alta (oficial) | — |
| Curva Treasury oficial | Macro | — | não | ⛔ (self via Treasury.gov) | alta (oficial) | — |

## 2. O que EU consigo implementar sozinho (sem chave)

1. **Fundamentos/earnings via Yahoo** — ✅ **feito** agora:
   `netlify/functions/yahoo-fundamentals.ts` (cookie + crumb + v7 quote em lote).
   Já é o **endpoint padrão** (`/.netlify/functions/yahoo-fundamentals`).
2. **FRED CSV** (juros, inflação, liquidez: `WALCL`, `RRPONTSYD`, `TGA`, `DFII10`…):
   `https://fred.stlouisfed.org/graph/fredgraph.csv?id=SERIE` — **sem chave**.
3. **COT (CFTC)** — arquivos CSV/ZIP oficiais de posicionamento (futuros/opções).
4. **SEC EDGAR** — `companyfacts` XBRL (receita, lucro, EPS) oficial US.
5. **Treasury.gov** — curva de juros oficial (XML/CSV diário).
6. **Notícias por RSS** — ✅ **feito**: Macro → News (`news.ts` + proxy `news.ts`), com
   curadoria por importância/dedupe. Financial Juice pode entrar via `NEWS_EXTRA_FEED`.
7. **Yahoo options chain** — `v7/finance/options` (cookie/crumb) — gregas/OI best-effort.

> Todos os itens acima eu implemento com proxy + cache + fallback offline, sem você contratar nada.
> O risco é o mesmo do Yahoo: **sem SLA** e pode bloquear IP de datacenter.

## 3. O que só premium entrega com qualidade

| Necessidade | Por que premium | Sugestão |
|---|---|---|
| Tempo real B3 / book | Yahoo/Brapi grátis têm delay e limites; B3 exige licença | B3 UP2DATA, Cedro, Bolsai |
| Opções com gregas/OI confiáveis (gamma de dealer) | Grátis é incompleto/atrasado | ORATS, Polygon Options, CBOE DataShop; ou broker (IBKR/Tradier) |
| Fundamentos com **estimates e surpresas** | Yahoo não traz consenso/histórico | FMP, Finnhub, Zacks |
| Notícias acionáveis/low latency | RSS é lento/genérico | Benzinga, Polygon News |
| Macro com revisões e vintages | FRED é bom, mas sem “as-reported” | Refinitiv, Trading Economics |
| COT normalizado/histórico limpo | CFTC é bruto | Nasdaq Data Link |

## 4. Decisões que preciso de você

1. **Nível de qualidade** por área: grátis best-effort ou premium com SLA?
2. Se premium: **qual provedor**, **plano**, e a **chave** (nunca no cliente).
   - Guardar como variável de ambiente **no servidor** (Netlify) e expor só um proxy.
3. **Deploy**: confirmar que as Functions estão publicando (o proxy de fundamentos já entra no
   deploy). Rodar `netlify env:set` se usar provider com key.
4. **B3**: você precisa de tempo real (licença) ou quote com delay serve?
5. **Opções**: quais ativos/expiries e se precisa de gregas calculadas ou só OI/volume.
6. **Notícias**: quer feed por símbolo, macro ou ambos?

## 5. Configuração (o que já está pronto)

- **Quotes**: `netlify/functions/yahoo-quote.ts` (single + batch) — sem key.
- **Fundamentos**: `netlify/functions/yahoo-fundamentals.ts` — sem key, endpoint padrão.
  Para trocar por FMP/Finnhub:
  ```text
  VITE_FUNDAMENTALS_ENDPOINT=https://seu-proxy/fundamentals
  ```
  (o proxy traduz o provedor para o contrato de `02-fundamentals-feed.md`).
- **Cache**: fundamentos 6h; quotes 30s intraday / 5min diário.

## 6. Checklist de verificação (humano + IA)

- [ ] `GET /.netlify/functions/yahoo-fundamentals?symbols=AAPL` responde 200 com `items`.
- [ ] Scanner mostra “Feed ok” e filtra por `pe < 25`.
- [ ] Se 502/crumb: decidir provider premium (FMP/Finnhub) e configurar proxy.
- [ ] Nenhuma key no bundle (`VITE_*` só aponta para proxy, nunca contém segredo).
- [ ] Rate limits e CORS conferidos no provedor escolhido.

## 7. Recomendação prática

1. **Agora (grátis):** usar Yahoo fundamentals já implementado + FRED/Treasury/CFTC quando
   precisar de macro/COT.
2. **Quando doer:** trocar fundamentos por **FMP ou Finnhub (free key)** — melhor custo/benefício;
   o app já aceita qualquer endpoint no contrato.
3. **Só se for operar de verdade:** opções/gamma (ORATS/Polygon) e B3 tempo real (B3/Cedro).
