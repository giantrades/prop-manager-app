// FONTE ÚNICA de navegação — sidebar (Navbar) + palette (App) + restore (Navbar).
// Antes os labels viviam em 2 lugares (MODULES no Navbar + PALETTE_ROUTES no App)
// e divergiam. Nova rota: adicionar 1x aqui (módulo + keywords). Rotas fora da
// sidebar (workspaces por aba) entram em EXTRA_ROUTES p/ continuarem no Cmd+K.
//
// Fonte: DOCS/10_MODULES/README.md (módulos) + shell-ux-foundation.md (Batch D).
import {
  LayoutDashboard,
  Wallet,
  ArrowDownToLine,
  Target,
  Building2,
  Settings,
  BookOpen,
  Activity,
  CalendarDays,
  Bell,
  TrendingUp,
  LineChart,
  ListOrdered,
  Sigma,
  Database,
  Receipt,
  Zap,
  FileText,
  PiggyBank,
  Sparkles,
  Tag,
  Globe2,
  Percent,
  Search,
  Newspaper,
  FlaskConical,
} from "lucide-react";

/* Navegação enxuta: Market absorve Macro/Crypto, Scanner fica só com o Screener
   e Research ganha workspace próprio (estratégias, lab, backtests, automação, opções).
   Ver DOCS/00_VISAO/visao-produto.md + DOCS/10_MODULES/README.md. */
export const MODULES = [
  {
    id: "home",
    label: "Home",
    icon: LayoutDashboard,
    dashboard: "/",
    children: [
      { to: "/", label: "Home", icon: LayoutDashboard, end: true, keywords: "command dashboard início" },
    ],
  },
  {
    id: "market",
    label: "Market",
    icon: LineChart,
    dashboard: "/market",
    children: [
      { to: "/market", label: "Environment", icon: LineChart, end: true, keywords: "market mercado cross-asset índices setores juros câmbio commodities cripto painel" },
      { to: "/market/heatmap", label: "Heatmap", icon: LineChart, keywords: "heatmap mapa calor setores treemap etfs etf temas fatores" },
      { to: "/market/breadth", label: "Breadth", icon: Activity, keywords: "breadth amplitude avanços quedas distribuição volume setores temas fatores" },
      { to: "/market/movers", label: "Movers", icon: TrendingUp, keywords: "movers altas baixas volume movimentos incomuns" },
      { to: "/macro", label: "Macro", icon: Globe2, keywords: "macro dashboard regime cross-asset indices commodities cambio dolar cripto pulso alertas" },
      { to: "/macro/rates", label: "Juros & Vol", icon: Percent, keywords: "macro juros rates liquidez treasury yields credito curva yield curve spreads volatilidade vix contango backwardation" },
      { to: "/macro/news", label: "Notícias", icon: Newspaper, keywords: "macro noticias news calendario manchetes importantes" },
    ],
  },
  {
    id: "scanner",
    label: "Scanner",
    icon: Search,
    dashboard: "/scanner",
    children: [
      { to: "/scanner", label: "Screener", icon: Search, end: true, keywords: "scanner screener filtro universo variação volume busca ordenar" },
    ],
  },
  {
    id: "contas",
    label: "Contas",
    icon: Wallet,
    dashboard: "/contas",
    children: [
      { to: "/contas", label: "Resumo", icon: Wallet, end: true, keywords: "contas dashboard resumo" },
      { to: "/accounts", label: "Contas", icon: Wallet, keywords: "contas prop banco carteira investimento" },
      { to: "/firms", label: "Firms", icon: Building2, keywords: "empresas corretoras firm proprfirm cadastro" },
    ],
  },
  {
    id: "trading",
    label: "Trading",
    icon: Activity,
    dashboard: "/trading",
    children: [
      { to: "/trading", label: "Resumo", icon: Activity, end: true, keywords: "trading dashboard resumo" },
      { to: "/journal", label: "Journal", icon: BookOpen, keywords: "journal review heatmap desempenho analise" },
      { to: "/trades", label: "Trades", icon: ListOrdered, keywords: "trades lista tabela importar exportar csv editar excluir" },
      { to: "/live-positions", label: "Positions & Orders", icon: TrendingUp, keywords: "posições abertas ordens live stoploss takeprofit fechar cancelar" },
    ],
  },
  {
    id: "research",
    label: "Research",
    icon: FlaskConical,
    dashboard: "/research",
    children: [
      { to: "/research", label: "Resumo", icon: FlaskConical, end: true, keywords: "research research lab estratégias robôs backtest automação opções visão geral" },
      { to: "/research/strategies", label: "Estratégias", icon: Target, keywords: "estratégias strategies cards winrate avg r profit factor expectancy edge robôs" },
      { to: "/research/lab", label: "Research Lab", icon: FlaskConical, keywords: "strategy research laboratório edge backtest setup estratégia pesquisa exemplos" },
      { to: "/research/backtests", label: "Backtests", icon: LineChart, keywords: "backtest validação operações trades rr risco retorno gráfico estratégia revisar" },
      { to: "/research/automation", label: "Automação", icon: Zap, keywords: "automação automation robôs robots bots python capital estratégia paper live operando" },
      { to: "/research/options", label: "Opções", icon: Sigma, keywords: "opções options chain gregas delta gamma theta vega payoff strike calls puts renda covered call analyzer" },
    ],
  },
  {
    id: "gastos",
    label: "Gastos",
    icon: Receipt,
    dashboard: "/gastos",
    children: [
      { to: "/gastos", label: "Resumo", icon: Receipt, end: true, keywords: "gastos dashboard resumo mobills" },
      { to: "/expenses", label: "Lançamentos", icon: Receipt, keywords: "despesas mobills lançamentos extrato" },
      { to: "/gastos/orcamento", label: "Orçamento e Projeção", icon: PiggyBank, keywords: "orçamento metas limite mensal quanto posso gastar projeção fluxo caixa" },
    ],
  },
  {
    id: "investimentos",
    label: "Investimentos",
    icon: PiggyBank,
    dashboard: "/investimentos",
    children: [
      { to: "/investimentos", label: "Resumo", icon: PiggyBank, end: true, keywords: "investimentos dashboard resumo" },
      { to: "/portfolio", label: "Portfolio", icon: TrendingUp, keywords: "investimentos ações cripto" },
      { to: "/payouts", label: "Payouts e Withdrawals", icon: ArrowDownToLine, keywords: "saques pagamentos withdrawals alocar" },
    ],
  },
  {
    id: "planejamento",
    label: "Planejamento",
    icon: Target,
    dashboard: "/planejamento",
    children: [
      { to: "/planejamento", label: "Resumo", icon: Target, end: true, keywords: "planejamento dashboard resumo" },
      { to: "/goals", label: "Goals", icon: Target, keywords: "metas objetivos" },
      { to: "/journal-events", label: "Marcos", icon: Sparkles, keywords: "marcos linha do tempo eventos vida" },
    ],
  },
  {
    id: "relatorios",
    label: "Relatórios",
    icon: FileText,
    dashboard: "/reports",
    children: [
      { to: "/reports", label: "Relatórios", icon: FileText, keywords: "relatórios fechamento mensal exportar" },
    ],
  },
  {
    id: "system",
    label: "Sistema",
    icon: Settings,
    dashboard: "/settings",
    children: [
      { to: "/settings", label: "Settings", icon: Settings, end: true, keywords: "configurações moeda conta sincronização nuvem" },
      { to: "/settings/notificacoes", label: "Notificações", icon: Bell, keywords: "notificações push ações alertas regras resumo diário" },
      { to: "/gastos/categorias", label: "Categorias de gastos", icon: Tag, keywords: "categorias subcategorias ícones cores mesclar gastos" },
      { to: "/quantower", label: "Quantower", icon: Zap, keywords: "sync bridge live conexões" },
      { to: "/import", label: "Dados Teste", icon: Database, keywords: "demo dados teste" },
    ],
  },
];

/* Rotas de workspace que NÃO viram aba (continuam no Cmd+K). Hoje vazio. */
export const EXTRA_ROUTES = [];

export const PALETTE_ROUTES = [
  ...MODULES.flatMap((m) =>
    m.children.map(({ to, label, keywords }) => ({ to, label, keywords: keywords ?? label })),
  ),
  ...EXTRA_ROUTES,
];
