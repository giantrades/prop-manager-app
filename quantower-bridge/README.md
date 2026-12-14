# QuantowerBridge — Local HTTP Bridge (v2)

Plugin C# que roda dentro do Quantower e expõe um servidor HTTP local para o webapp fazer auto-sync,
abrir/editar/fechar posições pelo celular e copy-trade.

## Setup

### 1. Abrir no Visual Studio
- Instale a extensão **Quantower Algo** no Visual Studio 2022
- Crie um novo projeto Quantower Strategy
- Substitua o código pelo conteúdo de `QuantowerBridge.cs`

### 2. Compilar
- Build → Build Solution (Ctrl+Shift+B)
- O .dll será gerado automaticamente

### 3. Instalar no Quantower
- Abra o Quantower
- Vá em **Strategies Manager**
- O strategy "BridgeStrategy" aparecerá automaticamente
- Clique **Run** para iniciar o bridge

### 4. Parear o token
- No primeiro run, o bridge gera um token (GUID) e salva em
  `%LOCALAPPDATA%\QuantowerBridge\token.txt`
- Copie esse token para o `.env`/config do app (`BRIDGE_TOKEN`).
- **Toda rota exige o header `X-Bridge-Token: <token>`** — sem ele, `401`.

### 5. Verificar
Abra no browser: `http://localhost:8787/status`

```json
{
  "online": true,
  "version": "2.1.7",
  "build": "2.1.7-202612141030",
  "platform": "quantower",
  "connectionsCount": 2,
  "connections": []
}
```

### Como saber qual versão está rodando (depois de compilar)

Três lugares, todos com a mesma informação:

1. **Log do Quantower** (painel de logs da estratégia) — no carregamento e no Run aparece:
   `🧩 QuantowerBridge v2.1.7 · build 2.1.7-202612141030 · carregada pelo Quantower`
2. **Arquivo de log** (`%LOCALAPPDATA%\QuantowerBridge\bridge.log`) — o mesmo banner + o
   caminho da **DLL**, a versão do assembly e a **data do arquivo** (prova de que a compilação
   nova entrou):
   `dll: ...\QuantowerBridge.dll · assembly v1.0.0.0 · arquivo de 2026-12-14 10:30:12`
3. **`/status` e `/health`** — `version` + `build`, onde `build` usa a **data do arquivo .dll**
   (não muda a cada request).

O `Description` da estratégia (Strategies Manager) também mostra `v2.1.7`.

## Autenticação (v2)

- Header obrigatório: `X-Bridge-Token: <token>` em **todas** as rotas, sem exceção
  (inclusive `/positions/close`, que no v1 não pedia nada).
- Token inválido/ausente → `401` com `{ success: false, error: { code: "invalid_token", ... } }`.
- Rotação: rode o bridge com `--rotate-token` (regenera o token e o app precisa reparear).
- O header `Access-Control-Allow-Private-Network` foi **removido** (04-BRIDGE_V2_SPEC.md).

## Endpoints

### Leitura

| Endpoint | Método | Descrição |
|----------|--------|-----------|
| `/status` | GET | Status + `version` + `build` (handshake do cliente) |
| `/health` | GET | `{ status, timestamp, version }` |
| `/accounts` | GET | Todas as contas de todas as connections |
| `/trades` | GET | Histórico de trades (optional: `?from=&to=`) |
| `/positions` | GET | Posições abertas com P&L em tempo real |
| `/orders` | GET | Ordens pendentes |
| `/symbols` | GET | Instrumentos negociáveis (`?q=` filtra por nome) — autocomplete no app |
| `/quote` | GET | Cotação de UM símbolo (`?symbol=`) → `{ symbol, last, bid, ask, tickSize, volumeType, symbolType }` (barato, pro candle em formação) |
| `/bar` | GET | **Candle em formação** + últimos fechados (`?symbol=&period=&limit=3`) → `{ bars, forming, tickSize, volumeType, symbolType }`. Poll curto (250–800ms) do gráfico |
| `/history` | GET | Candles (`?symbol=&period=1m\|5m\|15m\|30m\|1h\|4h\|1d&limit=300`) para o gráfico de gerenciamento |
| `/stream` | GET (SSE) | Stream contínuo de posições+ordens (`text/event-stream`, ~1.5s). Auth por `?token=` (EventSource não manda header) |

> **Gráfico de posição** (v2.1.6): `/history` e `/bar` chamam `Symbol.GetHistory(period, from)`
> **sem `toTime`** — com o limite direito a plataforma devolve um intervalo fechado e o
> candle em formação fica de fora (o app precisava "inventar" o candle com o último preço;
> era isso que deixava a wick errada e o candle atrasado). Sem `to`, o Quantower entrega
> **dados em tempo real**, incluindo o candle aberto, com high/low agregados de TODOS os
> ticks.
>
> **`time` = `TimeLeft`** (INÍCIO do candle), que é o que o lightweight-charts desenha.
>
> **`/bar`** (v2.1.6) devolve só 3 candles pra o app consultar a cada 250–800ms e manter o
> candle atual quente e com wick exata. `forming: true` avisa que a última barra ainda está
> aberta (o app então não deixa o tick "inventar" high/low).
>
> O app ainda aplica o preço de `/quote` (~800ms) na linha de preço e usa `tickSize` para
> encaixar SL/TP no tick real e mostrar a distância em **ticks + dinheiro**.
>
> **VWAP**: calculada no app a partir do `volume` dos candles acima (média ponderada,
> `(H+L+C)/3 × volume`), ancorada na sessão. Não depende de rota nova; se o feed devolver
> `volume = 0`, a linha fica desabilitada.
>
> **VWAP de tick volume** (v2.1.5): cada candle vem com `ticks` (nº de atualizações) e a
> resposta com `volumeType`/`symbolType`. Quando `volume == ticks` (ou o `volumeType` diz
> `Tick`), o feed está contando **ticks**, não contratos — o app pinta a VWAP de **verde
> neon** pra avisar. Funciona para forex, CFD de metal/índice e cripto CFD, sem depender
> do nome/sufixo do símbolo.
>
> **`tickSize`** (v2.1.4): vem em `/quote`, `/positions`, `/orders` e `/symbols`
> (`Symbol.TickSize`). Sem ele o app cai na menor casa decimal do preço — no NQ isso
> daria 0.01 em vez de 0.25 (ticks 4× maiores).

> **SL/TP de ordem pendente** (v2.1.3): `/orders/place` recebe preços **absolutos** (`sl`/`tp`)
> e converte para **offset em ticks relativo ao preço da ordem** — é o formato que o
> Quantower usa em brackets de ordem pendente. Enviar `PriceMeasurement.Absolute` aqui
> fazia o stop virar `-1 tick` (a 1 tick da entrada, às vezes acima dela). O bridge também
> rejeita SL/TP do lado errado do preço da ordem.
>
> **Preço de `/orders`** (v2.1.2): ordens `stop` reportam o nível em `triggerPrice` (o `price`
> costuma vir 0/-1 porque a execução é a mercado); `orderType`/`orderTypeId` vêm como texto
> (`Limit`, `Stop`, `StopLimit`). O app mostra `triggerPrice` para stop e `price` para limit.

> **P&L de `/trades`** (v2.1.1): cada trade fechado reporta `grossPnl` (soma dos fills de
> saída), `fee` (**entrada + saída**, as duas pernas da comissão) e `netPnl = grossPnl − fee − swaps`.
> Antes de 2.1.1 a fee das entradas era descartada: o `netPnl` saía maior que o saldo real
> (ex.: gross 380,50 e fees 153,00 deveriam dar 227,50, mas vinha 304 = só as saídas).

### Escrita (toda resposta `{ success, platformPositionId?, platformOrderId?, error? }`)

| Endpoint | Método | Body | Retorno |
|----------|--------|------|---------|
| `/positions/open` | POST | `{ accountId, symbol, side:'buy'\|'sell', qty, sl?, tp?, note?, clientOrderId }` | `{ success, platformPositionId, filledPrice, filledQty }` |
| `/positions/modify` | POST | `{ platformPositionId, sl?, tp?, clientOrderId }` | `{ success, platformPositionId }` |
| `/positions/close` | POST | `{ id, clientOrderId }` | `{ success }` |
| `/orders/place` | POST | `{ accountId, symbol, side, qty, type:'limit'\|'stop', price, sl?, tp?, clientOrderId }` | `{ success, platformOrderId }` |
| `/orders/modify` | POST | `{ platformOrderId, quantity?, price?, triggerPrice?, sl?, tp?, clientOrderId }` | `{ success, platformOrderId }` |
| `/orders/cancel` | POST | `{ platformOrderId, clientOrderId }` | `{ success }` |

> **OCO no SL/TP da posição** (v2.1.3): ordens de SL/TP criadas pelo bridge
> (`/positions/modify` quando a posição não tinha bracket) são registradas como OCO —
> quando uma é executada ou a posição fecha, a irmã é cancelada automaticamente. Sem
> isso, o TP continuava vivo depois do stop e podia abrir posição contrária.

## Streaming (SSE) — posições em tempo real

`GET /stream?token=<token>` mantém a conexão aberta e envia, a cada ~1.5s, um evento
`data: { positions, orders, timestamp }`. O app (`usePlatform`) abre via `EventSource`
quando o bridge está online e cai para polling (60s) se não puder.

- **Desktop**: praticamente tempo real com o app aberto.
- **Celular**: funciona **com o app em primeiro plano**. iOS/Android suspendem conexões
  quando o app vai para segundo plano — por isso o botão **"Manter tela ligada"**
  (Screen Wake Lock) em Positions & Orders, e o **Web Push** para alertas com o app fechado.
- **Rede**: no celular, exponha o bridge via **Tailscale** (URL `https://…ts.net`) — SSE
  exige HTTPS quando a página é HTTPS (evita mixed content). O token vai na query porque
  `EventSource` não permite header customizado; use só em rede privada/Tailscale.

## Idempotência

Toda escrita carrega `clientOrderId` (UUID gerado pelo app). O bridge guarda os últimos
200 `clientOrderId` (ou 10 min) — reenvio do mesmo `clientOrderId` retorna a mesma resposta
sem reenviar a ordem pro Quantower.

## Contrato de erro

```json
{ "success": false, "error": { "code": "...", "message": "...", "retryable": true } }
```

Códigos: `insufficient_margin | symbol_closed | market_closed | invalid_token |
position_not_found | order_not_found | quantower_disconnected | duplicate_client_order_id | unknown`.

## Configuração

- **Port**: Porta do servidor (default: 8787). Configurável nos parâmetros da strategy.
- **Allow External Access**: Se true, aceita conexões de outros PCs na rede (ex.: via Tailscale).

## Recuperação após reboot / hibernação

Depois de desligar o PC, o fluxo remoto (celular) depende de 3 partes: o **Quantower**
rodando a strategy `QuantowerBridge` (não auto-inicia), o **Tailscale** conectado e o
**Funnel** aplicado na porta 8787.

Sintoma clássico: `tailscale status` retorna `unexpected state: NoState` (ou "Tailscale is
starting"), com o serviço `Tailscale` rodando. No Windows isso vem do **NlaSvc**
(Reconhecimento de Locais de Rede) subir tarde/parado: o `tailscaled` trava em "starting"
e não consegue marcar o adaptador como rede privada. **Reiniciar o serviço Tailscale com o
NlaSvc de pé resolve.** A GUI (`tailscale-ipn.exe`) NÃO é necessária para o app (ele fala
com o bridge HTTP) e, se iniciada antes do tray existir, quebra com
`walk.NewNotifyIcon` — por isso não é mais auto-iniciada.

Recuperação em um clique (PowerShell **como administrador**):

```powershell
scripts\fix-bridge.bat
# ou
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\fix-bridge.ps1
```

O script: sobe `NlaSvc`/`netprofm`, espera o Tailscale conectar (sem a GUI), reinicia o
serviço se travar, reaplica `tailscale funnel --bg 8787`, verifica o bridge local
(`/status` com token) e o acesso público. A GUI só é usada como **último recurso**, depois
do Explorer pronto.

Automação (instalada ao rodar sem `-NoAutoStart`): tarefa agendada
`QuantowerBridge-AutoRecover` roda o script `-Silent` a cada logon e remove o antigo atalho
da GUI. Remova tudo com `-RemoveAutoStart`.

Endereços: **PC** = `http://127.0.0.1:8787`; **celular** = `https://gian-note.tailbafabd.ts.net`.

