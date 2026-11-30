import "server-only";

import { prisma } from "./db";
import { type Recommendation, type WatchEvent, buildSeeds, mergeCandidates } from "./recommend";
import { userShowAveragesFor } from "./scores";
import { getShowRecommendations } from "./tmdb";

export interface RecommendationSet {
  items: Recommendation[];
  /** Seed show names for the "Because you watched …" captions. */
  seedNames: Map<number, string>;
}

/**
 * Recommendations for the home page: recent diary entries (watched marks add no weight) become
 * weighted seed shows, TMDB suggests shows for each seed, and the lists are merged. Shows
 * the user has watched or put on a list are excluded. Computed per request; the TMDB
 * responses are cached for a day and shared across users.
 */
export async function recommendationsFor(userId: string): Promise<RecommendationSet> {
  const [logs, marks, listItems] = await Promise.all([
    prisma.logEntry.findMany({
      where: { userId },
      select: { watchedAt: true, episode: { select: { showId: true } } },
      orderBy: { watchedAt: "desc" },
      take: 5000,
    }),
    // Watched marks only keep a show out of the results; they add no weight.
    prisma.watchedMark.findMany({ where: { userId }, select: { episode: { select: { showId: true } } } }),
    prisma.listItem.findMany({
      where: { list: { userId } },
      select: { showId: true, episode: { select: { showId: true } }, season: { select: { showId: true } } },
    }),
  ]);

  // Only diary entries count toward a show's weight.
  const events: WatchEvent[] = logs.map((l) => ({ showId: l.episode.showId, at: l.watchedAt }));
  if (events.length === 0) return { items: [], seedNames: new Map() };

  const loggedShowIds = [...new Set(events.map((e) => e.showId))];
  const ratings = await userShowAveragesFor(userId, loggedShowIds);
  const seeds = buildSeeds(
    events,
    new Map(loggedShowIds.map((id) => [id, ratings.get(id)?.average ?? null])),
    new Date(),
  );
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
