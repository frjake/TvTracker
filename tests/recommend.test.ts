import { describe, expect, it } from "vitest";
import {
  type CandidateShow,
  HALF_LIFE_DAYS,
  LENGTH_CAP,
  SEED_COUNT,
  buildSeeds,
  lengthFactor,
  mergeCandidates,
  ratingFactor,
  recencyWeight,
  summarizeSeeds,
} from "@/lib/recommend";

const now = new Date(2026, 8, 16, 12, 0, 0);
const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);
const c = (id: number, name = `Show ${id}`): CandidateShow => ({ id, name, poster_path: null, first_air_date: null });

describe("recencyWeight", () => {
  it("is 1 today, halves every half-life, never exceeds 1", () => {
    expect(recencyWeight(now, now)).toBe(1);
    expect(recencyWeight(daysAgo(HALF_LIFE_DAYS), now)).toBeCloseTo(0.5);
    expect(recencyWeight(daysAgo(2 * HALF_LIFE_DAYS), now)).toBeCloseTo(0.25);
    expect(recencyWeight(daysAgo(-3), now)).toBe(1);
  });
});

describe("ratingFactor", () => {
  it("doubles every 50 points and treats unrated as neutral", () => {
    expect(ratingFactor(0)).toBeCloseTo(0.5);
    expect(ratingFactor(50)).toBe(1);
    expect(ratingFactor(100)).toBeCloseTo(2);
    expect(ratingFactor(75)).toBeCloseTo(Math.SQRT2);
    expect(ratingFactor(null)).toBe(1);
    expect(ratingFactor(undefined)).toBe(1);
  });
});

describe("lengthFactor", () => {
  it("shrinks long shows up to the cap", () => {
    expect(lengthFactor(1)).toBe(1);
    expect(lengthFactor(8)).toBeCloseTo(8 ** -0.75);
    expect(lengthFactor(LENGTH_CAP)).toBeCloseTo(LENGTH_CAP ** -0.75);
    expect(lengthFactor(500)).toBe(lengthFactor(LENGTH_CAP)); // capped
    expect(lengthFactor(0)).toBe(1);
  });
});

describe("buildSeeds", () => {
  it("weights recency, length and rating together", () => {
    const events = [
      // show 1: three episodes this week, 10-episode show
      { showId: 1, at: daysAgo(1) },
      { showId: 1, at: daysAgo(2) },
      { showId: 1, at: daysAgo(3) },
      // show 2: ten episodes three months ago, 10-episode show
      ...Array.from({ length: 10 }, () => ({ showId: 2, at: daysAgo(90) })),
      // show 3: a one-off watched today, loved
      { showId: 3, at: daysAgo(0) },
    ];
    const seeds = buildSeeds(events, new Map([[3, 100]]), now, { episodeCounts: new Map([[1, 10], [2, 10], [3, 1]]) });
    expect(seeds.map((s) => s.showId)).toEqual([3, 1, 2]);
    expect(seeds[0].weight).toBeCloseTo(2); // 1 × length 1 × rating 2
    expect(seeds[2].weight).toBeCloseTo((10 * 0.5 ** (90 / HALF_LIFE_DAYS)) / 10 ** 0.75, 6);
  });

  it("a recently finished miniseries beats an older binge of a long show", () => {
    const events = [
      ...Array.from({ length: 6 }, (_, i) => ({ showId: 1, at: daysAgo(1 + i / 10) })), // 6-episode miniseries, yesterday
      // 133-episode show binged over a month that ended a month ago (the Clone Wars case)
      ...Array.from({ length: 130 }, (_, i) => ({ showId: 2, at: daysAgo(30 + (i * 30) / 130) })),
    ];
    const seeds = buildSeeds(events, new Map(), now, { episodeCounts: new Map([[1, 6], [2, 133]]) });
    expect(seeds.map((s) => s.showId)).toEqual([1, 2]);
  });

  it("caps the length penalty so very long shows aren't punished more than a 26-episode one", () => {
    const today = Array.from({ length: 5 }, () => ({ at: daysAgo(0) }));
    const events = [...today.map((e) => ({ ...e, showId: 1 })), ...today.map((e) => ({ ...e, showId: 2 }))];
    const [a, b] = buildSeeds(events, new Map(), now, { episodeCounts: new Map([[1, 26], [2, 500]]) });
    expect(a.weight).toBeCloseTo(b.weight);
  });

  it("falls back to the show's log count when its length is unknown", () => {
    const events = Array.from({ length: 4 }, () => ({ showId: 7, at: daysAgo(0) }));
    expect(buildSeeds(events, new Map(), now)[0].weight).toBeCloseTo(4 * lengthFactor(4));
  });

  it("caps the number of seeds", () => {
    const events = Array.from({ length: 10 }, (_, i) => ({ showId: i + 1, at: daysAgo(i) }));
    expect(buildSeeds(events, new Map(), now, { limit: 3 }).map((s) => s.showId)).toEqual([1, 2, 3]);
  });

  it("uses the top 10 by default, or every show when fewer are available", () => {
    const many = Array.from({ length: 14 }, (_, i) => ({ showId: i + 1, at: daysAgo(i) }));
    expect(buildSeeds(many, new Map(), now).map((s) => s.showId)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const few = Array.from({ length: 4 }, (_, i) => ({ showId: i + 1, at: daysAgo(i) }));
    expect(buildSeeds(few, new Map(), now).map((s) => s.showId)).toEqual([1, 2, 3, 4]);
  });

  it("returns nothing for no events", () => {
    expect(buildSeeds([], new Map(), now)).toEqual([]);
  });
});

describe("mergeCandidates", () => {
  const seedA = { showId: 100, weight: 2 };
  const seedB = { showId: 200, weight: 1 };

  it("sums contributions across seeds and ranks by total", () => {
    const out = mergeCandidates(
      [
        { seed: seedA, results: [c(1), c(2), c(3)] },
        { seed: seedB, results: [c(3), c(2)] },
      ],
      new Set(),
    );
    // 1: 2/1 = 2 ; 2: 2/2 + 1/2 = 1.5 ; 3: 2/3 + 1/1 ≈ 1.67
    expect(out.map((r) => r.show.id)).toEqual([1, 3, 2]);
  });

  it("attributes each recommendation to the seed that contributed most", () => {
    const out = mergeCandidates(
      [
        { seed: seedA, results: [c(9), c(8), c(3)] },
        { seed: seedB, results: [c(3)] },
      ],
      new Set(),
    );
    const three = out.find((r) => r.show.id === 3)!;
    expect(three.becauseShowId).toBe(200); // 1/1 from B beats 2/3 from A
    expect(out.find((r) => r.show.id === 9)!.becauseShowId).toBe(100);
  });

  it("drops excluded shows and respects the limit", () => {
    const out = mergeCandidates([{ seed: seedA, results: [c(1), c(2), c(3), c(4)] }], new Set([2]), 2);
    expect(out.map((r) => r.show.id)).toEqual([1, 3]);
  });
});

describe("constants", () => {
  it("seeds from up to 10 shows", () => {
    expect(SEED_COUNT).toBe(10);
  });
});

describe("summarizeSeeds", () => {
  it("counts each seed's log entries and finds its latest one", () => {
    const events = [
      { showId: 1, at: daysAgo(5) },
      { showId: 1, at: daysAgo(1) },
      { showId: 2, at: daysAgo(40) },
      { showId: 3, at: daysAgo(2) }, // not a seed
    ];
    const out = summarizeSeeds(events, [{ showId: 1, weight: 2 }, { showId: 2, weight: 0.4 }]);
    expect(out.get(1)).toEqual({ logCount: 2, lastLogged: daysAgo(1) });
    expect(out.get(2)).toEqual({ logCount: 1, lastLogged: daysAgo(40) });
    expect(out.has(3)).toBe(false);
  });
});
