// Abas de módulo — cada módulo (âncora da sidebar) é um workspace: a dashboard
// dele mostra estas abas para navegar às demais páginas do módulo. Fonte única:
// `navConfig.js` (mesma lista que a sidebar e a palette usam).
//
// Uso: <ModuleTabs module="dinheiro" />
// Ver DOCS/11_PAGE_MAP.md.
import React, { useEffect } from 'react';
import { NavLink } from 'react-router-dom';
import { MODULES } from './navConfig';
import { prefetchPage } from './routeLoaders';
import { useLivePositionCount } from '@apps/state';

// Rotas que "possuem" posições abertas — recebem a bolinha verde quando há posição viva.
// (Só a de Positions & Orders; a sidebar marca o módulo Trading.)
const LIVE_ROUTES = ['/live-positions'];

export default function ModuleTabs({ module: moduleId }) {
  const mod = MODULES.find((m) => m.id === moduleId);
  const liveCount = useLivePositionCount();
  // Prefetch dos chunks das abas ao montar — trocar de aba fica instantâneo.
  useEffect(() => {
    if (!mod) return;
    for (const c of mod.children) prefetchPage(c.to);
  }, [mod]);
  if (!mod || mod.children.length <= 1) return null;
  return (
    <nav className={`ws-tabs${mod.children.length > 6 ? ' ws-tabs-many' : ''}`} aria-label={`Seções de ${mod.label}`}>
      {mod.children.map(({ to, label, end, group }, i) => (
        <React.Fragment key={to}>
          {group && i > 0 && <span className="ws-tab-group">{group}</span>}
          <NavLink
            to={to}
            end={end}
            className={({ isActive }) => `ws-tab${isActive ? ' active' : ''}`}
            onMouseEnter={() => prefetchPage(to)}
            onFocus={() => prefetchPage(to)}
          >
            {label}
            {liveCount > 0 && LIVE_ROUTES.includes(to) && (
              <span className="ws-tab-dot" title={`${liveCount} posição(ões) aberta(s)`} aria-label={`${liveCount} posição(ões) aberta(s)`} />
            )}
          </NavLink>
        </React.Fragment>
      ))}
    </nav>
  );
}
