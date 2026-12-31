/* Drift.Path — configurable terrain asset slots for the five biomes.
 *
 * The app never generates artwork. Each of the five core biomes exposes an
 * optional image slot filled only by user-supplied files in `public/terrain/`
 * (or a custom URL set in Settings). When a slot is empty or broken, the
 * CSS/gradient fallback scenery is used instead.
 *
 * File naming contract (all optional, WebP/PNG/JPG):
 *   public/terrain/biome-1.webp -> Biome 1 · Home Garden
 *   public/terrain/biome-2.webp -> Biome 2 · Workshop Town
 *   public/terrain/biome-3.webp -> Biome 3 · Lookout Peak
 *   public/terrain/biome-4.webp -> Biome 4 · Sky Citadel
 *   public/terrain/biome-5.webp -> Biome 5 · Sky Canopy
 */

export interface TerrainSlot {
  /** 0-based biome tier (0..4 map to the five core biomes). */
  tier: number;
  key: string;
  label: string;
  /** Default asset path the user may drop a file at. */
  defaultPath: string;
  /** Accepted file names inside public/terrain/. */
  acceptedFiles: string[];
  fallback: string;
}

export const TERRAIN_SLOTS: TerrainSlot[] = [
  { tier: 0, key: 'home-garden', label: 'Home Garden', defaultPath: '/terrain/biome-1.webp', acceptedFiles: ['biome-1.webp', 'biome-1.png', 'biome-1.jpg'], fallback: 'sky + hill gradients' },
  { tier: 1, key: 'workshop-town', label: 'Workshop Town', defaultPath: '/terrain/biome-2.webp', acceptedFiles: ['biome-2.webp', 'biome-2.png', 'biome-2.jpg'], fallback: 'sunset gradient + workshop silhouettes' },
  { tier: 2, key: 'lookout-peak', label: 'Lookout Peak', defaultPath: '/terrain/biome-3.webp', acceptedFiles: ['biome-3.webp', 'biome-3.png', 'biome-3.jpg'], fallback: 'alpine gradient + peaks' },
  { tier: 3, key: 'sky-citadel', label: 'Sky Citadel', defaultPath: '/terrain/biome-4.webp', acceptedFiles: ['biome-4.webp', 'biome-4.png', 'biome-4.jpg'], fallback: 'violet gradient + towers' },
  { tier: 4, key: 'sky-canopy', label: 'Sky Canopy', defaultPath: '/terrain/biome-5.webp', acceptedFiles: ['biome-5.webp', 'biome-5.png', 'biome-5.jpg'], fallback: 'dusk gradient + cloud bridges' },
];

export const TERRAIN_OVERRIDE_KEY = 'drift.path.terrain.v1';

export function terrainSlotFor(tier: number): TerrainSlot | null {
  return TERRAIN_SLOTS.find((slot) => slot.tier === tier) ?? null;
}

/** Read user-configured terrain URLs (tier -> url) from localStorage. */
export function readTerrainOverrides(): Record<number, string> {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return {};
    const raw = window.localStorage.getItem(TERRAIN_OVERRIDE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const result: Record<number, string> = {};
    for (const slot of TERRAIN_SLOTS) {
      const value = (parsed as Record<string, unknown>)[slot.key];
      if (typeof value === 'string' && sanitizeTerrainUrl(value)) result[slot.tier] = value.trim();
    }
    return result;
  } catch {
    return {};
  }
}

/** Only same-origin paths or https URLs are accepted for terrain overrides. */
export function sanitizeTerrainUrl(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 400) return null;
  if (/^\/[A-Za-z0-9._/-]+$/.test(trimmed) && !trimmed.startsWith('/..')) return trimmed;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:') return null;
    return url.toString();
  } catch {
    return null;
  }
}

export function writeTerrainOverrides(overrides: Record<number, string>): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const payload: Record<string, string> = {};
    for (const slot of TERRAIN_SLOTS) {
      const value = overrides[slot.tier];
      if (typeof value === 'string' && sanitizeTerrainUrl(value)) payload[slot.key] = value.trim();
    }
    if (Object.keys(payload).length === 0) {
      window.localStorage.removeItem(TERRAIN_OVERRIDE_KEY);
      return;
    }
    window.localStorage.setItem(TERRAIN_OVERRIDE_KEY, JSON.stringify(payload));
  } catch {
    // best-effort
  }
}

/** Resolve the configured image URL for a biome tier (override wins over the default slot path). */
export function terrainImageUrl(tier: number, overrides: Record<number, string> = {}): string | null {
  const slot = terrainSlotFor(tier);
  if (!slot) return null;
  const override = overrides[tier];
  if (override && sanitizeTerrainUrl(override)) return override.trim();
  return slot.defaultPath;
}
