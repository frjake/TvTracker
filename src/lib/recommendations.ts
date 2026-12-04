import "server-only";

import { prisma } from "./db";
import { type Recommendation, type WatchEvent, buildSeeds, lengthFactor, mergeCandidates, ratingFactor, summarizeSeeds } from "./recommend";
import { userShowAveragesFor } from "./scores";
import { getShowRecommendations } from "./tmdb";

export interface RecommendationSet {
  items: Recommendation[];
  /** Seed show names for the "Because you watched …" captions. */
  seedNames: Map<number, string>;
}

/** Diary entries (up to the 5,000 most recent) and the user's per-show ratings: everything seeds need. */
async function loadSeedInputs(userId: string) {
  const logs = await prisma.logEntry.findMany({
    where: { userId },
    select: { watchedAt: true, episode: { select: { showId: true } } },
    orderBy: { watchedAt: "desc" },
    take: 5000,
  });
  // Only diary entries count toward a show's weight.
  const events: WatchEvent[] = logs.map((l) => ({ showId: l.episode.showId, at: l.watchedAt }));
  const loggedShowIds = [...new Set(events.map((e) => e.showId))];
  const [averages, shows] = await Promise.all([
    userShowAveragesFor(userId, loggedShowIds),
    prisma.show.findMany({ where: { id: { in: loggedShowIds } }, select: { id: true, numberOfEpisodes: true } }),
  ]);
  const ratings = new Map(loggedShowIds.map((id) => [id, averages.get(id)?.average ?? null]));
  // TMDB's aired regular-episode count; buildSeeds falls back to the log count when unknown.
  const episodeCounts = new Map(shows.map((s) => [s.id, s.numberOfEpisodes]));
  return { events, loggedShowIds, ratings, episodeCounts };
}

export interface SeedDetail {
  showId: number;
  name: string;
  posterPath: string | null;
  weight: number;
  /** Log entries that fed the weight. */
  logCount: number;
  /** Episode count used for the length factor (TMDB's, else the log count). */
  episodes: number;
  lengthFactor: number;
  lastLogged: Date;
  /** Mean of the user's episode ratings for the show, or null. */
  rating: number | null;
  ratingFactor: number;
}

/** The shows currently driving the user's recommendations, heaviest first (for Dev stats). */
export async function seedDetailsFor(userId: string): Promise<SeedDetail[]> {
  const { events, ratings, episodeCounts } = await loadSeedInputs(userId);
  const seeds = buildSeeds(events, ratings, new Date(), { episodeCounts });
  if (seeds.length === 0) return [];
  const shows = await prisma.show.findMany({ where: { id: { in: seeds.map((s) => s.showId) } }, select: { id: true, name: true, posterPath: true } });
  const summary = summarizeSeeds(events, seeds);
  const byId = new Map(shows.map((s) => [s.id, s]));
  return seeds.map((seed) => {
    const rating = ratings.get(seed.showId) ?? null;
    const sum = summary.get(seed.showId)!;
    return {
      showId: seed.showId,
      name: byId.get(seed.showId)?.name ?? `Show ${seed.showId}`,
      posterPath: byId.get(seed.showId)?.posterPath ?? null,
      weight: seed.weight,
      logCount: sum.logCount,
      episodes: episodeCounts.get(seed.showId) ?? sum.logCount,
      lengthFactor: lengthFactor(episodeCounts.get(seed.showId) ?? sum.logCount),
      lastLogged: sum.lastLogged,
      rating,
      ratingFactor: ratingFactor(rating),
    };
  });
}

/**
 * Recommendations for the home page: recent diary entries (watched marks add no weight) become
 * weighted seed shows, TMDB suggests shows for each seed, and the lists are merged. Shows
 * the user has watched or put on a list are excluded. Computed per request; the TMDB
 * responses are cached for a day and shared across users.
 */
export async function recommendationsFor(userId: string): Promise<RecommendationSet> {
  const [{ events, loggedShowIds, ratings, episodeCounts }, marks, listItems] = await Promise.all([
    loadSeedInputs(userId),
    // Watched marks only keep a show out of the results; they add no weight.
    prisma.watchedMark.findMany({ where: { userId }, select: { episode: { select: { showId: true } } } }),
    prisma.listItem.findMany({
      where: { list: { userId } },
      select: { showId: true, episode: { select: { showId: true } }, season: { select: { showId: true } } },
    }),
  ]);

  if (events.length === 0) return { items: [], seedNames: new Map() };
  const seeds = buildSeeds(events, ratings, new Date(), { episodeCounts });
  if (seeds.length === 0) return { items: [], seedNames: new Map() };

  // Never recommend something already logged, marked watched, or on one of the user's lists.
  const exclude = new Set<number>([...loggedShowIds, ...marks.map((m) => m.episode.showId)]);
  for (const li of listItems) {
    const showId = li.showId ?? li.episode?.showId ?? li.season?.showId;
    if (showId != null) exclude.add(showId);
  }

  const [lists, seedShows] = await Promise.all([
    Promise.all(
      seeds.map((seed) =>
        getShowRecommendations(seed.showId)
          .then((page) => ({ seed, results: page.results }))
          .catch(() => ({ seed, results: [] })), // one failed seed shouldn't sink the section
      ),
    ),
    prisma.show.findMany({ where: { id: { in: seeds.map((s) => s.showId) } }, select: { id: true, name: true } }),
  ]);

  return {
    items: mergeCandidates(lists, exclude),
    seedNames: new Map(seedShows.map((s) => [s.id, s.name])),
  };
}
