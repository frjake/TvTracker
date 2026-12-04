// Pure scoring for the home-page "Recommended for you" section (no server imports;
// unit-tested in tests/recommend.test.ts). Tuning constants live here.

/** Age at which a watch counts half as much as one from today. */
export const HALF_LIFE_DAYS = 14;
/**
 * Long shows would win on episode volume alone, so a show's summed recency is divided by
 * min(episodes, LENGTH_CAP) ^ LENGTH_POWER. The cap stops very long shows (a 187-episode
 * sitcom you're watching now) being penalised more than a two-season one.
 */
export const LENGTH_CAP = 26;
export const LENGTH_POWER = 0.75;
/** A show's weight doubles for every this-many rating points above 50 (halves below). */
export const RATING_DOUBLING = 50;
/** How many of the user's heaviest logged shows drive the recommendations (fewer if fewer are logged). */
export const SEED_COUNT = 10;
/** How many recommendations to show. */
export const RESULT_COUNT = 12;

const DAY_MS = 86_400_000;

export interface WatchEvent {
  showId: number;
  at: Date;
}

export interface Seed {
  showId: number;
  weight: number;
}

export interface CandidateShow {
  id: number;
  name: string;
  poster_path: string | null;
  first_air_date: string | null;
}

export interface Recommendation {
  show: CandidateShow;
  score: number;
  /** The seed that contributed most — "Because you watched …". */
  becauseShowId: number;
}

/** 1 for a watch today, 0.5 at one half-life, 0.25 at two, … Future dates count as today. */
export function recencyWeight(at: Date, now: Date): number {
  const days = Math.max(0, (now.getTime() - at.getTime()) / DAY_MS);
  return 0.5 ** (days / HALF_LIFE_DAYS);
}

/** 2^((score − 50) / RATING_DOUBLING): 0 % → ×0.5, 50 % → ×1, 100 % → ×2. Unrated → ×1. */
export function ratingFactor(score: number | null | undefined): number {
  return score == null ? 1 : 2 ** ((score - 50) / RATING_DOUBLING);
}

/** 1 / min(episodes, LENGTH_CAP)^LENGTH_POWER: 1 → ×1, 8 → ×0.21, 26 or more → ×0.087. */
export function lengthFactor(episodes: number): number {
  return 1 / Math.min(LENGTH_CAP, Math.max(1, episodes)) ** LENGTH_POWER;
}

export interface SeedOptions {
  /** How many seeds to return (default SEED_COUNT). */
  limit?: number;
  /** Episode count per show (TMDB's aired regular episodes). Missing → the show's log count. */
  episodeCounts?: Map<number, number | null>;
}

/**
 * Per show: summed recency of its log entries × length factor × the user's rating factor.
 * Returns the heaviest `limit` shows.
 */
export function buildSeeds(
  events: WatchEvent[],
  ratings: Map<number, number | null>,
  now: Date,
  { limit = SEED_COUNT, episodeCounts = new Map() }: SeedOptions = {},
): Seed[] {
  const totals = new Map<number, { recency: number; logs: number }>();
  for (const e of events) {
    const t = totals.get(e.showId) ?? { recency: 0, logs: 0 };
    t.recency += recencyWeight(e.at, now);
    t.logs += 1;
    totals.set(e.showId, t);
  }
  return [...totals.entries()]
    .map(([showId, t]) => ({
      showId,
      weight: t.recency * lengthFactor(episodeCounts.get(showId) ?? t.logs) * ratingFactor(ratings.get(showId)),
    }))
    .filter((s) => s.weight > 0)
    .sort((a, b) => b.weight - a.weight || a.showId - b.showId)
    .slice(0, limit);
}

/** Per seed: how many log entries fed its weight and when it was last logged. */
export function summarizeSeeds(events: WatchEvent[], seeds: Seed[]): Map<number, { logCount: number; lastLogged: Date }> {
  const wanted = new Set(seeds.map((s) => s.showId));
  const out = new Map<number, { logCount: number; lastLogged: Date }>();
  for (const e of events) {
    if (!wanted.has(e.showId)) continue;
    const cur = out.get(e.showId);
    if (!cur) out.set(e.showId, { logCount: 1, lastLogged: e.at });
    else {
      cur.logCount += 1;
      if (e.at > cur.lastLogged) cur.lastLogged = e.at;
    }
  }
  return out;
}

/**
 * Merges each seed's recommendation list: a candidate scores Σ seedWeight / (rank + 1), so a
 * show several recent favourites point at rises. Excluded ids are dropped; ties break by name.
 */
export function mergeCandidates(
  lists: { seed: Seed; results: CandidateShow[] }[],
  exclude: Set<number>,
  limit = RESULT_COUNT,
): Recommendation[] {
  const byId = new Map<number, Recommendation & { best: number }>();
  for (const { seed, results } of lists) {
    results.forEach((show, rank) => {
      if (exclude.has(show.id)) return;
      const contribution = seed.weight / (rank + 1);
      const existing = byId.get(show.id);
      if (!existing) {
        byId.set(show.id, { show, score: contribution, becauseShowId: seed.showId, best: contribution });
      } else {
        existing.score += contribution;
        if (contribution > existing.best) {
          existing.best = contribution;
          existing.becauseShowId = seed.showId;
        }
      }
    });
  }
  return [...byId.values()]
    .sort((a, b) => b.score - a.score || a.show.name.localeCompare(b.show.name))
    .slice(0, limit)
    .map(({ show, score, becauseShowId }) => ({ show, score, becauseShowId }));
}
