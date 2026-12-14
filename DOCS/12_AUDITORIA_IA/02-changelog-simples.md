# Changelog simples — o que mudou no app (explicado sem tecniquês)

> Este arquivo é para VOCÊ: cada mudança explicada em linguagem normal — o que mudou,
> onde aparece e por quê. Atualizado a cada etapa. O plano técnico/checklist fica em
> `01-backlog.md` e a análise da auditoria em `00-analise-auditoria-profissional.md`.

---

## Já entregue ANTES da auditoria (contexto)
- **Seletor de período global** (Mês · Intervalo de X a Y · Tudo) em Home, Trading, Contas,
  Investimentos, Planejamento e Gastos. Tudo na tela respeita o período escolhido.
- **Gastos com histórico por mês** (estilo Mobills): você escolhe o mês e a dashboard inteira
  muda; “A pagar” também passou a ser do período.
- **Impostos como categoria de despesa**: tipos IR, DARF, ITBI, IPTU, IOF, Cripto, Exterior;
  widget “Impostos” no resumo do Gastos (total do período, por tipo e “desde o início”).
  O antigo “Tax cockpit” de day trade foi **removido**.
- **Firms**: cor e ícone; a conexão (Quantower/cTrader) pode ser ligada a uma firm, e as contas
  daquela conexão herdam a firm. Cor/ícone aparecem nas contas e nos gráficos.
- **Contas**: status enxutos (**Challenge · Funded · Live · Standby**); formulário de conta prop
  simplificado; removidos campos inúteis (Moeda, ID na plataforma, “peso rateio”).
- **Conexões**: cards por conexão com status; associar/criar contas do bridge; botão “Ver exemplo”.
- **Positions & Orders** (live): ver posições e ordens, editar SL/TP, fechar, cancelar e enviar
  nova ordem; o bridge agora devolve SL/TP.
- **Sincronização**: tudo que é do usuário sincroniza (inclusive categorias, firms, conexões,
  “lido” das notificações). Só fica no aparelho o que é do aparelho (token da ponte, cache, etc.).
- **Demo** que se desliga sozinho quando você cadastra sua primeira conta.
- **Sincronização de período na URL**: o período escolhido fica no endereço (dá pra voltar/compartilhar).

---

## P0 — Prioridade máxima (entregue)
- **P0-01 — Nome certo do número**: onde estava escrito “ROI” (que era payouts ÷ capital), agora
  está **“Payout Yield”**, com legenda “payouts / capital nominal”. Em Trading e Contas.
- **P0-02 — “Frescor dos dados” (widget na Home)**: mostra, com a **idade** de cada um,
  se o **Quantower** está conectado, quando foi a **última sincronização de trades**, quantas
  **cotações** estão em cache e o **USD/BRL**. Se algum dado estiver velho, avisa.
- **P0-03 — Insights com “abrir →”**: cada insight/aviso agora mostra a **fonte** (a conta que
  gerou o número) e um link **“abrir →”** que leva ao lugar certo do app.
- **P0-04 — Notificações melhores**: severidade clara (**Crítico / Atenção / Info / Ok**), botão
  **“Abrir contexto”**, **“Adiar 1 dia”** (snooze) e **“Dispensar”**. O que você lê/dispensa fica
  sincronizado entre aparelhos.
- **P0-05 — Abrir detalhe sem sair da tela (Entity Drawer)**: clicar numa conta nos widgets da Home
  abre um **painel lateral** com o resumo, sem trocar de página.
- **P0-06 — Período no endereço (URL)**: o período escolhido vai para o link; recarregar/voltar
  mantém, e dá pra compartilhar.
- **P0-07 — Comparação com o período anterior**: nos KPIs da Home, ao lado do valor aparece
  **▲/▼** com a diferença vs o período anterior (ex.: saldo dos Gastos, PnL acumulado).

## P1 — Analítico e gestão (em andamento)
- **P1-01 — Risk Headroom (Trading)**: por conta prop, mostra a **equity** e **quanto do limite de
  drawdown já foi usado** (barra colorida: verde/amarelo/vermelho conforme o risco).
- **P1-02 — PnL por dia (Trading)**: barras verdes/vermelhas com o resultado de **cada dia**.
- **P1-03 — Expectancy móvel (Trading)**: uma linha que mostra a **expectativa média a cada 20 trades**
  (ajuda a ver se o “edge” está melhorando ou piorando).
- **P1-04 — MAE/MFE (Trading)**: quanto o trade andou **contra** (MAE) e **a favor** (MFE) antes de
  fechar, com a razão MFE/MAE. (Só aparece quando o trade tem esses dados/fills.)
- **P1-05 — Heatmap por dia da semana (Trading)** *(parcial)*: mostra como você performa em cada dia
  (nº de trades, acerto, R médio e PnL, com cor). Falta a versão por **sessão/hora e setup**.
- **P1-06 — R em caixa (Trading)**: mínimo, Q1, mediana, Q3 e máximo do R, + quantos **outliers**.
- **P1-09 — Account Matrix (Contas)**: uma **tabela** comparando todas as contas:
  tipo, status, equity/saldo, % de drawdown, payouts, nº de trades e última sincronização.
- **P1-10 — Payout Waterfall (Contas)**: mostra **Bruto → (−) Taxas → Líquido** com barras.
- **P1-07 — Strategy Matrix (Trading)**: uma **tabela por estratégia** com nº de trades, acerto,
  R médio, profit factor e expectancy — ordenada por expectancy. Estratégia com menos de 20 trades
  aparece com **`*` (amostra insuficiente)**, pra você não se enganar com pouco dado.
- **P1-11 — Orçado × realizado (Gastos)**: por categoria, quanto você planejou vs quanto gastou,
  com barra **verde** (dentro) ou **vermelha** (estourou) e o percentual.
- **P1-12 — Composição dos gastos por mês (Gastos)**: gráfico de **barras empilhadas** mostrando
  como cada categoria pesa mês a mês (top 6 + “Outros”).
- **P1-13 — Taxa de poupança (Gastos)**: quanto do que entrou você **poupou** (%) e a comparação
  com o **período anterior**.
- **P1-14 — Quick Add (Gastos)**: um **lançamento rápido** direto no resumo — escolhe conta, valor,
  categoria e nota e clica “Adicionar”, sem abrir a página de lançamentos.
- **P1-16 — Performance relativa (Investimentos)**: gráfico comparando o **seu portfólio** com o
  **CDI**, os dois começando em **100**. Se a sua linha fica acima, você bateu o CDI no período.
- **P1-15 — Fluxo do patrimônio (Investimentos)**: um “waterfall” do período mostrando
  **Entradas → (−) Gastos → (−) Custos de firm → PnL de trading → Variação**. Ajuda a ver de onde
  o patrimônio subiu ou desceu.

---

## Passo 3 — continuidades + próximo nível (entregue)
- **A1 — Heatmap por sessão (Trading)**: mostra PnL, acerto e R médio por **Ásia /
  Londres / Nova York / fora de sessão**, com cor pela intensidade.
- **A2 — Cenário do forecast (Planejamento)**: barras de **hoje → 30 → 60 → 90 dias**
  com o fluxo mensal líquido, pra ver o horizonte de caixa.
- **A3 — MAE/MFE do bridge**: o plugin do Quantower agora manda **quanto o trade andou
  contra (MAE) e a favor (MFE)**, em dólar, lidos dos fills reais. O app usa esses valores
  quando existem e cai no cálculo aproximado quando não. *(Precisa recompilar o bridge no Quantower.)*
- **A4 — Telas que "explicam" enquanto carregam/erram**: no lugar do texto "Carregando…",
  um **esqueleto** no formato da tela; se der erro, aparece **o que houve, por quê e como
  resolver**, com botão **Tentar novamente** (Trading, Gastos, Investimentos, Contas,
  Planejamento e Relatórios).
- **B5 — Insights auditáveis**: cada insight agora mostra a **métrica** (nome padronizado),
  a **evidência** (os números que o sustentam, ao passar o mouse) e o **limiar** (a regra
  que disparou, ex.: `>= 50%`). Ficou fácil conferir de onde veio cada frase.
- **B6 — Abrir detalhe de qualquer entidade sem sair da tela**: clicar em **conta, ação,
  estratégia, ativo, payout ou lançamento** abre a gaveta lateral com o resumo e um link
  para o módulo.
- **B7 — Gráficos clicáveis (drill-down)**: clicar numa **barra de PnL por dia** mostra os
  trades daquele dia; clicar num **mês de payouts** mostra os payouts do mês; clicar numa
  **posição/treemap** abre o ativo; clicar num **lançamento** abre o detalhe.
- **B8 — Resumo diário por push**: novo interruptor **"Resumo diário"** em
  Settings → Notificações push. Um job no servidor envia, 1x/dia, um retrospecto das
  **últimas 24h** (trading, entrou/gastou, payouts pendentes) — só com números que o app
  já calculou. *(Requer agendar o job; ver `supabase/README-push.md` § 6.)*

## Pendências (executadas nesta rodada)
- **Cartão ligado aos lançamentos**: ao lançar uma despesa você agora escolhe um **cartão
  cadastrado** (não digita o nome). A dashboard do Gastos mostra a **fatura aberta por dia
  de fechamento** e quanto do **limite** já foi usado. (Também corrigi um bug em que cartão,
  “já pago”, vencimento, tags e anexos se perdiam ao adicionar.)
- **Strategy Matrix por versão**: no Trading, um botão alterna a tabela entre **por
  estratégia** e **por versão do playbook** (o campo “Versão do playbook” do journal),
  comparando resultado de cada versão.
- **Seletor de contas do Trading melhorado**: pensado para **20+ contas** — busca, ordenar
  por tipo, “selecionar todas (filtradas)”, contador e escolha múltipla para comparar. A
  seleção **fica salva** (sincroniza) e vai no **endereço** (dá pra compartilhar). No
  **Gastos não existe filtro de conta** — ele é sempre geral, como você pediu.
- **RLS (segurança do banco) auditado**: descobri que **10 tabelas** tinham RLS ligada
  **sem nenhuma regra de acesso** (isso bloqueia o sync) e que faltavam colunas usadas pelo
  app. Criei a migration **`005_rls_and_sync_columns.sql`** com as regras e as colunas —
  **é preciso aplicá-la** (`supabase db push`) para valer.

## Pendências 2 (executadas)
- **Histórico de proventos + Calendário de renda (Investimentos → Proventos)**: total recebido,
  média por mês, gráfico de proventos por mês e ranking por ativo; e um **calendário do mês**
  mostrando, dia a dia, o que **já recebeu** e os **anúncios (data-com)** — com navegação entre meses.
- **Fila offline de ordens (Positions & Orders)**: se a ponte do Quantower estiver **offline**, enviar/
  alterar/cancelar/fechar ordem **não se perde** — entra numa **fila** e aparece um aviso
  “N na fila · Enviar agora”. Quando a ponte volta, a fila é **reexecutada em ordem**, sem duplicar
  (mesmo `clientOrderId`). Erros de verdade (ex.: dados inválidos) **não** entram na fila.
- **Editar ordem pendente**: botão **Editar** em cada ordem — muda quantidade/preço/SL/TP e confirma
  (substitui a ordem: cancela e recria). Funciona também na fila offline.
- **Streaming das posições (LIVE)**: com o bridge atualizado, Positions & Orders mostra um selo **LIVE**
  e as posições/ordens atualizam em **~1,5s** (em vez de 60s). No celular, com o app aberto + botão
  **“Manter tela ligada”**; fechado, continuam os **alertas por push**.
- **Proventos**: **widget no resumo de Investimentos** e **histórico/calendário** na aba Proventos.
  Decisão: **sem** “projeção automática” (era estimativa do app) — recebidos e anunciados são manuais.

## Como ler o status
- `01-backlog.md` → checklist por item (`[x]` feito / `[ ]` pendente).
- Este documento → explicação simples do que cada item faz.
- Toda entrega roda com verificação automática (build + testes) antes de ir para produção.

## P2 � em andamento
- **P2-02 � Sa�de da plataforma (Positions & Orders)**: um painel compacto mostrando **plataforma,
  n� de conex�es, posi��es abertas, ordens pendentes e a �ltima sincroniza��o** � pra voc� ver
  num relance se a ponte est� saud�vel.
- **P2-01 � Sync Center (Quantower)**: mostra o **�ltimo run de sincroniza��o**: quando foi,
  quantos trades foram **criados**, **atualizados** e **ignorados**.
- **P2-03 � Exposure + Position Heatmap (Positions & Orders)**: mostra o **total long vs short**
  (barras) e um **mapa de calor por s�mbolo** onde a cor indica o PnL (verde ganho, vermelho perda,
  intensidade = tamanho), com a quantidade long/short de cada s�mbolo.
- **P1-08 � Rule Adherence (Trading)**: cruza o **checklist do dia** com o **resultado do dia**.
  Mostra a ader�ncia m�dia, quantos dias voc� seguiu o plano (=80%) e o **PnL m�dio** nos dias em
  que seguiu vs nos que n�o seguiu � pra ver se a disciplina est� pagando.
- **P1-17 � Filtros globais (conta/estrat�gia)**: al�m do per�odo, agora d� para filtrar por
  **conta** e por **estrat�gia** � e isso vai para o endere�o (compartilh�vel). Aplicado no
  Trading e no Gastos.
- **P1-18 � Empty states acion�veis (slice)**: quando n�o h� dados, a tela agora diz o que fazer
  com um atalho (ex.: �Sem despesas no per�odo ? lan�ar�; �Sem estrat�gia ? abrir Journal�).
- **P2-05 � Relat�rio do per�odo (Relat�rios)**: a p�gina agora tem **seletor de per�odo** e um
  **resumo do per�odo** (entrou/gastou/saldo) + **fluxo do patrim�nio** (entradas ? gastos ?
  custos ? PnL trading ? payouts ? varia��o). Bom para �como foi o m�s�.
- **P2-06 � �Posso comprar isso?� (Planejamento)**: voc� digita o valor de uma compra e o app
  mostra o seu **caixa livre agora**, **como fica depois** e um veredito (cabe / repense).
- **P2-09 � Treemap do portf�lio (Investimentos)**: um mapa de blocos onde o **tamanho** de cada
  bloco � o valor do ativo � �timo para ver concentra��o num relance.
- **P2-07 � Runway (Planejamento)**: quantos **meses** seu caixa livre cobre, usando o **gasto m�dio
  mensal** dos �ltimos 3 meses. (Scenario Cone fica como continua��o.)
- **P2-13 � Auditoria de rotas/legacy**: comparei rotas � navega��o � links. Resultado: **/risk** e
  **/networth** eram ��rf�s� (existiam s� por URL, sem link) e foram **removidas**; **/playbook**
  fica (� usado pelo Journal). Navega��o e rotas agora est�o alinhadas.
- **P2-11 � Metric Registry leve**: um documento (`03-metric-registry.md`) com **nome, defini��o e
  fonte** de cada m�trica (evita diverg�ncia de nome/f�rmula). Regra: a UI nunca recalcula.
- **P2-12 � Reserva de imposto (Gastos ? Impostos)**: nova linha **�A pagar (reservar)�** com o total
  de impostos lan�ados como **ainda n�o pagos**.
- **P2-08 � Proje��o de metas (Planejamento)**: para cada meta em aberto, estima em **quantos meses**
  (e em que **m�s/ano**) ela � atingida, no ritmo do **fluxo mensal l�quido** do forecast.
- **P2-10 � Cart�es como entidade (Sistema ? Settings)**: agora voc� cadastra o cart�o com
  **limite, dia de fechamento, dia de vencimento, bandeira e conta**. Fica sincronizado.
  (Migration `004` aplicada no banco.)
- **P2-04 � Vers�o do playbook no trade (Journal)**: campo **�Vers�o do playbook�** ao lan�ar/editar
  um trade � base para comparar desempenho por vers�o. (Coluna nova `strategy_version` no banco.)

---

## Correções recentes — posições ao vivo (bridge) + Journal

- **Trade que ficava "aberto" para sempre depois de cair a conexão**: a reconciliação das posições
  ao vivo agora é **por conexão**. Cada conexão tem o seu tempo: ao (re)conectar, o app espera
  alguns segundos antes de confiar no que ela reportou; depois disso, o que a conexão **deixou de
  reportar, fechou** — o mapa fecha só o trade que a conexão confirmou não estar mais aberto.
  Conexão **desconectada nunca** fecha posição (não dá para confirmar que fechou). Vale para o
  **mapa de sessões do Journal** e para a tela de **posições ao vivo**.
- **cTrader**: um "deal" (execução já com PnL) entrava como trade **aberto para sempre**. Agora
  entra como **fechado**, no próprio instante/preço do deal.
- **Mapa de sessões do Journal**: horários das sessões agora são **DST-exatos** (se ajustam sozinhos
  quando cada bolsa muda o horário de verão) e as **notícias** (red folders USD/EUA) aparecem como
  plaquinhas **direto no mapa**, no horário certo, com tooltip ao passar o mouse/toque.

---

## Correções — gráfico da posição/ordem (ao vivo, SL/TP em ticks)

- **Candle em formação agora acompanha o mercado**: antes o gráfico só andava de **5 em 5
  segundos** e reaplicava os 300 candles inteiros a cada atualização (o desenho ficava lento e a
  escala "pulava"). Agora o preço ao vivo entra **no candle atual ~1×/s** e o gráfico só redesenha
  o que **mudou**. No **1m** você vê o candle respirar junto com a plataforma.
- **Candle "congelado"/hora errada**: o bridge manda o **fim** do candle; o gráfico desenha pelo
  **início**. O candle atual vinha com horário no futuro e não atualizava. Agora o horário é
  convertido e o candle em formação aparece na hora.
- **Escala previsível**: SL/TP muito longe não "achata" mais os candles (só entra na escala o que
  está perto do que está desenhado).
- **SL/TP da ORDEM no gráfico (como no Quantower)**: a linha da ordem mostra **SL/TP e quantos
  ticks** cada um está do preço; arrastar o SL/TP da ordem **move o bracket**; arrastar a ordem
  **move o bracket junto** (offset em ticks).
- **Leitura na própria linha**: cada SL/TP mostra **distância em ticks + quanto vale em dinheiro**
  naquele nível (ex.: `SL 18.340,25 · 40 tk · -$100,00`), usando o **tick real** do instrumento
  (bridge 2.1.4 manda `tickSize`) e o valor do ponto aprendido do PnL da plataforma.
- **Menos carga na plataforma**: cotação de 1 símbolo por vez (`/quote`) em vez de varrer a lista
  de instrumentos a cada 1s; histórico é consultado sem sobrepor pedidos.
- **Para ativar o tick exato/`/quote`: atualize o bridge para a 2.1.4** (recopilar
  `quantower-bridge/QuantowerBridge.cs`). Sem atualizar, o gráfico funciona igual, mas os "ticks"
  são estimados pela menor casa decimal do preço.
- **VWAP real (linha teal) no gráfico**: média do preço **ponderada pelo volume** dos candles
  (`(H+L+C)/3 × volume`), calculada no app — sem chamada extra, sem fonte paralela. Ela
  **reinicia no começo da sessão**, detectando a pausa do pregão pelos próprios candles (CME
  para na manutenção, ação para no overnight; cripto sem pausa ancora em 00:00 UTC). O botão
  `VWAP` no topo liga/desliga e mostra o valor atual; se o feed não manda volume, ele fica
  desabilitado com o motivo no tooltip. No diário a VWAP é uma só, acumulada da janela.
- **VWAP verde neon = tick volume (não contratos)**: o app descobre isso **pelo dado**, não
  pelo nome do símbolo. Se o `volume` do candle anda igual ao número de **ticks** do candle
  (`volume == ticks`), o feed está contando atualizações — típico de forex, CFD de metal,
  índice e cripto CFD. Aí a linha fica neon pra você lembrar que aquela ponderação é por
  atividade, não por contratos negociados. (Bridge 2.1.5 manda `ticks` + `volumeType`.)

---

## Correções — wick do candle e velocidade do gráfico

- **A causa da wick errada**: o bridge pedia o histórico com **data final fixa** (`to = agora`)
  e o Quantower devolvia só candles **fechados** — o candle em formação ficava de fora e o
  app "inventava" esse candle amostrando o último preço 1×/s. Wick nasce de **todo** tick, não
  de uma amostra: daí o desenho estranho e o atraso de até 1 período.
- **Agora o candle em formação vem do agregador da plataforma**: `GetHistory` é chamado **sem**
  data final (a doc do Quantower chama isso de "real-time data") e o horário do candle passou a
  ser o **início** (`TimeLeft`). Nova rota **`/bar`** devolve só 3 candles e o app consulta a
  cada **250ms** (1m) / 400ms (5m) / 700ms (15m/30m) / 1,2s (maiores): **wick exata**, com
  latência de fração de segundo. O `/history` de 300 candles só mantém a janela (10s).
- **O tick não mexe mais no high/low quando a plataforma já manda o candle aberto** — evita
  wick "amostrada" e candle que encolhe. Sem `/bar` (bridge antigo), o modo anterior continua.
- **Etiquetas do gráfico no estilo Quantower**: SL/TP/ordem/entrada ficam na **esquerda** com
  margem, linha até a direita e uma **marca na régua de preço** (barra da direita). Informação
  enxuta: `SL  -$190,00  38 tk` + pílula do preço; a ordem mostra só a **quantidade** (o tipo
  você já sabe pela posição em relação ao preço). O preço atual virou a linha nativa do chart.
- **Versão do bridge visível no log**: depois de compilar no Visual Studio, o log do Quantower
  mostra `🧩 QuantowerBridge v2.1.7 · build …`, o caminho da **DLL**, a versão do assembly e a
  **data do arquivo** — assim dá pra confirmar que a compilação nova entrou (o `/status` também
  traz `version` e `build`, agora estável).

