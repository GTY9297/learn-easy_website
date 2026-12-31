export function todayISO(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseISO(iso: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  if (
    Number.isNaN(date.getTime()) ||
    date.getFullYear() !== y ||
    date.getMonth() !== m - 1 ||
    date.getDate() !== d
  ) {
    return null;
  }
  return date;
}

export function isValidISODate(iso: string): boolean {
  return parseISO(iso) !== null;
}

export function addDaysISO(iso: string, days: number): string {
  const date = parseISO(iso);
  if (!date) return iso;
  date.setDate(date.getDate() + days);
  return todayISO(date);
}

export function daysBetween(fromISO: string, toISO: string): number {
  const from = parseISO(fromISO);
  const to = parseISO(toISO);
  if (!from || !to) return 0;
  return Math.round((to.getTime() - from.getTime()) / 86_400_000);
}

/** Monday = 0 … Sunday = 6 for a calendar date. */
export function weekdayMondayIndex(iso: string): number {
  const date = parseISO(iso);
  if (!date) return 0;
  return (date.getDay() + 6) % 7;
}

/** ISO date of the Monday in the week containing `iso`. */
export function startOfWeekISO(iso: string): string {
  return addDaysISO(iso, -weekdayMondayIndex(iso));
}

export function formatShortDate(iso: string): string {
  const date = parseISO(iso);
  if (!date) return iso;
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

export function formatLongDate(iso: string): string {
  const date = parseISO(iso);
  if (!date) return iso;
  return date.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
}

export function weekdayShort(iso: string): string {
  const date = parseISO(iso);
  if (!date) return '';
  return date.toLocaleDateString('en-US', { weekday: 'short' });
}

/** Days in a month (monthIndex 0 = January). */
export function daysInMonth(year: number, monthIndex: number): number {
  return new Date(year, monthIndex + 1, 0).getDate();
}

/** Month key YYYY-MM for grouping calendar cells. */
export function monthKey(year: number, monthIndex: number): string {
  return `${year}-${String(monthIndex + 1).padStart(2, '0')}`;
}

/** Friendly hour-based greeting used by the Today Dashboard. */
export function greetingForNow(now: Date = new Date()): string {
  const hour = now.getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}
