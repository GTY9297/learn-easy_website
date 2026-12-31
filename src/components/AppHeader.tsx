import { CalendarDays, CircleUserRound, Home, Map, MessageCircle, PlayCircle, Settings } from 'lucide-react';
import type { RoutePath } from '../types';
import { NAV_ROUTES } from '../lib/router';

interface AppHeaderProps {
  route: RoutePath;
  hasState: boolean;
  onNavigate: (to: RoutePath) => void;
}

const NAV_ICONS: Record<string, typeof Home> = {
  '/app': Home,
  '/timetable': CalendarDays,
  '/roadmap': Map,
  '/learn': PlayCircle,
  '/tutor': MessageCircle,
};

export function AppHeader({ route, hasState, onNavigate }: AppHeaderProps) {
  return (
    <header className="dp-header no-print">
      <div className="dp-header-inner">
        <button type="button" className="dp-brand" onClick={() => onNavigate('/')} aria-label="JustLearn home">
          <span className="dp-brand-mark" aria-hidden="true">
            <svg viewBox="0 0 32 32" width="22" height="22" fill="none">
              <path d="M6 24c5-1 5-9 10-9s5 6 10 5" stroke="currentColor" strokeWidth="3.6" strokeLinecap="round" strokeDasharray="0.5 6" />
              <circle cx="6" cy="24" r="3.2" fill="currentColor" />
              <circle cx="26" cy="20" r="3.2" fill="currentColor" />
            </svg>
          </span>
          <span className="dp-brand-name">JustLearn</span>
        </button>

        {hasState ? (
          <nav className="dp-nav" aria-label="Primary sections">
            {NAV_ROUTES.map((item) => {
              const Icon = NAV_ICONS[item.path] ?? Home;
              const active = route === item.path;
              return (
                <button
                  key={item.path}
                  type="button"
                  className={`dp-nav-item ${active ? 'is-active' : ''}`}
                  aria-label={item.label}
                  title={item.label}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => onNavigate(item.path)}
                >
                  <Icon size={16} strokeWidth={2.6} aria-hidden="true" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>
        ) : (
          <div className="dp-header-spacer" />
        )}

        <div className="dp-header-actions">
          {hasState ? (
            <button
              type="button"
              className={`dp-icon-btn ${route === '/settings' ? 'is-active' : ''}`}
              onClick={() => onNavigate('/settings')}
              aria-label="Settings"
              title="Settings"
            >
              <Settings size={18} aria-hidden="true" />
            </button>
          ) : (
            <button type="button" className="dp-icon-btn" onClick={() => onNavigate('/setup')} aria-label="Set up your plan" title="Set up">
              <CircleUserRound size={18} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
