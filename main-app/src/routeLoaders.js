// Fonte única dos chunks por rota (lazy) + prefetch. O prefetch é chamado pelas
// abas de módulo (ModuleTabs) para que trocar de aba dentro do módulo seja
// instantâneo (sem flash de Suspense). Ver App.jsx.
export const pageLoaders = {
  '/': () => import('./pages/command/HomePage.jsx'),
  '/gastos': () => import('./pages/command/GastosDashboardPage.jsx'),
  '/gastos/orcamento': () => import('./pages/command/BudgetPage.jsx'),
  '/gastos/categorias': () => import('./pages/command/CategoriasPage.jsx'),
  '/contas': () => import('./pages/command/AccountsDashboardPage.jsx'),
  '/trading': () => import('./pages/command/TradingDashboardPage.jsx'),
  '/investimentos': () => import('./pages/command/InvestmentsDashboardPage.jsx'),
  '/planejamento': () => import('./pages/command/PlanningDashboardPage.jsx'),
  '/research': () => import('./pages/research/ResearchDashboardPage.jsx'),
  '/journal': () => import('./pages/trading/JournalPage.jsx'),
  '/trades': () => import('./pages/trading/TradesPage.jsx'),
  '/playbook': () => import('./pages/trading/PlaybookPage.jsx'),
  '/research/strategies': () => import('./pages/trading/StrategiesPage.jsx'),
  '/research/lab': () => import('./pages/trading/StrategyResearchPage.jsx'),
  '/research/backtests': () => import('./pages/trading/BacktestReviewPage.jsx'),
  '/research/automation': () => import('./pages/trading/RobotsPage.jsx'),
  '/research/options': () => import('./pages/trading/OptionsPage.jsx'),
  '/accounts': () => import('./pages/trading/AccountsPage.jsx'),
  '/payouts': () => import('./pages/trading/PayoutsPage.jsx'),
  '/settings': () => import('./pages/trading/SettingsPage.jsx'),
  '/settings/notificacoes': () => import('./pages/trading/NotificationsSettingsPage.jsx'),
  '/goals': () => import('./pages/trading/WealthEditors.jsx').then((m) => ({ default: m.GoalsManagePage })),
  '/live-positions': () => import('./pages/trading/LivePositionsPage.jsx'),
  '/import': () => import('./pages/trading/DataPage.jsx'),
  '/quantower': () => import('./pages/trading/QuantowerPage.jsx'),
  '/portfolio': () => import('./pages/command/EngineViews.jsx').then((m) => ({ default: m.PortfolioPage })),
  '/forecast': () => import('./pages/command/EngineViews.jsx').then((m) => ({ default: m.ForecastPage })),
  '/firms': () => import('./pages/trading/FirmsPage.jsx'),
  '/expenses': () => import('./pages/command/EngineViews.jsx').then((m) => ({ default: m.ExpensesPage })),
  '/journal-events': () => import('./pages/command/EngineViews.jsx').then((m) => ({ default: m.FinancialJournalPage })),
  '/reports': () => import('./pages/command/ReportsPage.jsx'),
  '/market': () => import('./pages/market/MarketDashboardPage.jsx'),
  '/market/heatmap': () => import('./pages/market/MarketHeatmapPage.jsx'),
  '/market/breadth': () => import('./pages/market/MarketBreadthPage.jsx'),
  '/market/movers': () => import('./pages/market/MarketMoversPage.jsx'),
  '/macro': () => import('./pages/macro/MacroDashboardPage.jsx'),
  '/macro/news': () => import('./pages/macro/MacroNewsPage.jsx'),
  '/macro/rates': () => import('./pages/macro/MacroRatesVolPage.jsx'),
  '/scanner': () => import('./pages/scanner/ScannerScreenerPage.jsx'),
};

const prefetched = new Set();

/** Baixa o chunk da rota (uma vez). Tolerante a erro (offline). */
export function prefetchPage(path) {
  if (!path || prefetched.has(path)) return;
  const loader = pageLoaders[path];
  if (!loader) return;
  prefetched.add(path);
  try { Promise.resolve(loader()).catch(() => prefetched.delete(path)); } catch { prefetched.delete(path); }
}
