import type { RoutePath } from '../types';

export const ROUTES: RoutePath[] = [
  '/',
  '/setup',
  '/app',
  '/timetable',
  '/roadmap',
  '/learn',
  '/tutor',
  '/settings',
];

/** The five top-level sections shown in navigation. */
export const NAV_ROUTES: Array<{ path: RoutePath; label: string }> = [
  { path: '/app', label: 'Home' },
  { path: '/timetable', label: 'Timetable' },
  { path: '/roadmap', label: 'Roadmap' },
  { path: '/learn', label: 'Learn' },
  { path: '/tutor', label: 'AI Tutor' },
];

export function resolveRoute(pathname: string): RoutePath {
  const normalized = pathname !== '/' ? pathname.replace(/\/+$/, '') : '/';
  return (ROUTES as string[]).includes(normalized) ? (normalized as RoutePath) : '/';
}

export function routeTitle(route: RoutePath): string {
  switch (route) {
    case '/setup':
      return 'Set up · JustLearn';
    case '/app':
      return 'Today Dashboard · JustLearn';
    case '/timetable':
      return 'Timetable & Calendar Scheduler · JustLearn';
    case '/roadmap':
      return 'Roadmap View · JustLearn';
    case '/learn':
      return 'Learn · JustLearn';
    case '/tutor':
      return 'AI Tutor · JustLearn';
    case '/settings':
      return 'Settings · JustLearn';
    case '/':
    default:
      return 'JustLearn — learn it, prove it, keep it';
  }
}

export function isEditSetup(pathname: string, search: string): boolean {
  if (resolveRoute(pathname) !== '/setup') return false;
  return new URLSearchParams(search).get('edit') === '1';
}

export function hrefFor(route: RoutePath): string {
  return route;
}
