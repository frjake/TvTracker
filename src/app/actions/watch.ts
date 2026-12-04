"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { recordActivity } from "@/lib/activity";
import { requireUser } from "@/lib/auth";
import { ACTIVITY_TYPE, RATING_MAX, RATING_MIN } from "@/lib/constants";
import { airedEpisodes } from "@/lib/airing";
import { dateKey, dayBounds, endOfDayTimestamp, isDateString, todayString } from "@/lib/dates";
import { ensureSeason } from "@/lib/cache";
import { prisma } from "@/lib/db";
import { standingUpdatesForEdit } from "@/lib/log-edits";
import { resolveShowSeasons, resolveTarget } from "@/lib/targets";

export type ActionState = { error?: string; ok?: boolean } | undefined;

// ---------- shared parsing ----------

const ratingField = z.preprocess(
  (v) => (v === "" || v == null ? undefined : v),
  z.coerce.number().int().min(RATING_MIN).max(RATING_MAX).optional(),
);

/** The user's latest diary entry on a YYYY-MM-DD day (optionally ignoring one entry). */
async function latestLogOnDay(userId: string, dateStr: string, excludeId?: string): Promise<Date | null> {
  const { start, end } = dayBounds(dateStr);
  const latest = await prisma.logEntry.findFirst({
    where: { userId, watchedAt: { gte: start, lt: end }, ...(excludeId ? { id: { not: excludeId } } : {}) },
    orderBy: { watchedAt: "desc" },
    select: { watchedAt: true },
  });
  return latest?.watchedAt ?? null;
}

/** Every mutation touches several pages (item, diary, profile, feed); refresh them all. */
function refresh() {
  revalidatePath("/", "layout");
}

// ---------- watched marks ----------

export async function toggleWatched(formData: FormData) {
  const user = await requireUser();
  const { episodeId } = await resolveTarget(formData);
  if (episodeId == null) throw new Error("Episode required");

  const existing = await prisma.watchedMark.findUnique({
    where: { userId_episodeId: { userId: user.id, episodeId } },
  });
  if (existing) {
    await prisma.watchedMark.delete({ where: { id: existing.id } });
  } else {
    await prisma.watchedMark.create({ data: { userId: user.id, episodeId } });
  }
  refresh();
}

/** Marks every aired episode of the season watched (idempotent). */
export async function markSeasonWatched(formData: FormData) {
  const user = await requireUser();
  const { season } = await resolveTarget(formData);

  // Upcoming episodes are skipped; they can still be marked one at a time.
  await prisma.$transaction(
    airedEpisodes(season, todayString()).map((ep) =>
      prisma.watchedMark.upsert({
        where: { userId_episodeId: { userId: user.id, episodeId: ep.id } },
        create: { userId: user.id, episodeId: ep.id },
        update: {},
      }),
    ),
  );
  refresh();
}

export async function unmarkSeasonWatched(formData: FormData) {
  const user = await requireUser();
  const { season } = await resolveTarget(formData);
  await prisma.watchedMark.deleteMany({ where: { userId: user.id, episode: { seasonId: season.id } } });
  refresh();
}

/** Marks every aired episode of every season watched (specials optional). Fetches seasons as needed. */
export async function markShowWatched(formData: FormData) {
  const user = await requireUser();
  const showId = z.coerce.number().int().positive().parse(formData.get("showId"));
  const includeSpecials = formData.get("includeSpecials") === "on";
  const { seasons } = await resolveShowSeasons(showId, includeSpecials);

  for (const s of seasons) {
    const season = await ensureSeason(showId, s.seasonNumber);
    if (!season) continue;
    await prisma.$transaction(
      airedEpisodes(season, todayString()).map((ep) =>
        prisma.watchedMark.upsert({
          where: { userId_episodeId: { userId: user.id, episodeId: ep.id } },
          create: { userId: user.id, episodeId: ep.id },
          update: {},
        }),
      ),
    );
  }
  refresh();
}

/** Removes the user's watched marks for the whole show (specials included). Log entries stay. */
export async function unmarkShowWatched(formData: FormData) {
  const user = await requireUser();
  const showId = z.coerce.number().int().positive().parse(formData.get("showId"));
  await prisma.watchedMark.deleteMany({ where: { userId: user.id, episode: { showId } } });
  refresh();
}

// ---------- diary ----------

const logSchema = z.object({
  watchedOn: z.string().refine(isDateString, "Pick a valid date"),
  rating: ratingField,
  reviewText: z.string().trim().max(10_000).optional(),
  containsSpoilers: z.boolean(),
  rewatch: z.boolean(),
});

function parseLogFields(formData: FormData) {
  return logSchema.safeParse({
    watchedOn: formData.get("watchedOn"),
    rating: formData.get("rating"),
    reviewText: formData.get("reviewText") ?? undefined,
    containsSpoilers: formData.get("containsSpoilers") === "on",
    rewatch: formData.get("rewatch") === "on",
  });
}

/** Logs one episode watch; an attached rating/review also becomes the standing one. */
export async function logEpisode(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = parseLogFields(formData);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input" };
  const { watchedOn, rating, reviewText, containsSpoilers, rewatch } = parsed.data;

  const { episodeId } = await resolveTarget(formData);
  if (episodeId == null) return { error: "Episode required" };

  const entry = await prisma.logEntry.create({
    data: {
      userId: user.id,
      episodeId,
      // Always the last entry of its day, even when backdated.
      watchedAt: endOfDayTimestamp(watchedOn, await latestLogOnDay(user.id, watchedOn)),
      rating: rating ?? null,
      reviewText: reviewText || null,
      rewatch,
    },
  });

  if (rating != null) {
    await prisma.rating.upsert({
      where: { userId_episodeId: { userId: user.id, episodeId } },
      create: { userId: user.id, episodeId, value: rating },
      update: { value: rating },
    });
  }
  if (reviewText) {
    await prisma.review.upsert({
      where: { userId_episodeId: { userId: user.id, episodeId } },
      create: { userId: user.id, episodeId, body: reviewText, containsSpoilers },
      update: { body: reviewText, containsSpoilers },
    });
  }

  await recordActivity({ userId: user.id, type: ACTIVITY_TYPE.LOG, episodeId, logEntryId: entry.id });
  refresh();
  return { ok: true };
}

/** Logs every aired episode of a season on one day, 1 s apart so episode order is preserved. */
export async function logSeason(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = parseLogFields(formData);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input" };
  const { watchedOn, rating, reviewText, containsSpoilers, rewatch } = parsed.data;

  const { season } = await resolveTarget(formData);
  // Only episodes that have aired; upcoming ones can still be logged individually.
  const episodes = airedEpisodes(season, todayString());
  if (episodes.length === 0) return { error: "None of this season's episodes have aired yet" };

  // After the day's existing entries, one second apart in episode order.
  const now = new Date();
  const latest = await latestLogOnDay(user.id, watchedOn);
  await prisma.logEntry.createMany({
    data: episodes.map((ep, i) => ({
      userId: user.id,
      episodeId: ep.id,
      watchedAt: endOfDayTimestamp(watchedOn, latest, now, i),
      rewatch,
    })),
  });

  if (rating != null) {
    await prisma.rating.upsert({
      where: { userId_seasonId: { userId: user.id, seasonId: season.id } },
      create: { userId: user.id, seasonId: season.id, value: rating },
      update: { value: rating },
    });
  }
  if (reviewText) {
    await prisma.review.upsert({
      where: { userId_seasonId: { userId: user.id, seasonId: season.id } },
      create: { userId: user.id, seasonId: season.id, body: reviewText, containsSpoilers },
      update: { body: reviewText, containsSpoilers },
    });
  }

  // One feed row for the whole season rather than one per episode.
  await recordActivity({ userId: user.id, type: ACTIVITY_TYPE.LOG, seasonId: season.id });
  refresh();
  return { ok: true };
}

/**
 * Edits a diary entry's date, rating, review text and rewatch flag. A rating or review the user
 * changes here also updates the standing one; unchanged or cleared ones leave it untouched
 * (see standingUpdatesForEdit). A changed date makes the entry
 * the last one of its new day; an unchanged date keeps the original timestamp.
 */
export async function updateLogEntry(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const id = z.string().parse(formData.get("id"));
  const parsed = parseLogFields(formData);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input" };
  const { watchedOn, rating, reviewText, containsSpoilers, rewatch } = parsed.data;

  const entry = await prisma.logEntry.findUnique({ where: { id } });
  if (!entry || entry.userId !== user.id) return { error: "Log entry not found" };

  // Moving an entry to another day makes it the last entry of that day.
  let watchedAt = entry.watchedAt;
  if (dateKey(entry.watchedAt) !== watchedOn) {
    watchedAt = endOfDayTimestamp(watchedOn, await latestLogOnDay(user.id, watchedOn, id));
  }
  await prisma.logEntry.update({
    where: { id },
    data: {
      watchedAt,
      rating: rating ?? null,
      reviewText: reviewText || null,
      rewatch,
    },
  });

  // Only fields the user actually changed carry over to the episode's rating/review, so
  // re-saving an old entry can't overwrite a newer rating or review with its stale copy.
  const episodeId = entry.episodeId;
  const carry = standingUpdatesForEdit(entry, { rating: rating ?? null, reviewText: reviewText || null });
  if (carry.rating != null) {
    await prisma.rating.upsert({
      where: { userId_episodeId: { userId: user.id, episodeId } },
      create: { userId: user.id, episodeId, value: carry.rating },
      update: { value: carry.rating },
    });
  }
  if (carry.reviewText) {
    await prisma.review.upsert({
      where: { userId_episodeId: { userId: user.id, episodeId } },
      create: { userId: user.id, episodeId, body: carry.reviewText, containsSpoilers },
      update: { body: carry.reviewText, containsSpoilers },
    });
  }
  refresh();
  return { ok: true };
}

export async function deleteLogEntry(formData: FormData) {
  const user = await requireUser();
  const id = z.string().parse(formData.get("id"));
  await prisma.logEntry.deleteMany({ where: { id, userId: user.id } });
  refresh();
}

// ---------- standing rating ----------

/** Sets (or, with an empty value, clears) the user's rating for an episode or season. */
export async function rateItem(formData: FormData) {
  const user = await requireUser();
  const value = ratingField.parse(formData.get("value"));
  const { episodeId, seasonId } = await resolveTarget(formData);

  const where =
    episodeId != null
      ? { userId_episodeId: { userId: user.id, episodeId } }
      : { userId_seasonId: { userId: user.id, seasonId: seasonId! } };

  if (value == null) {
    await prisma.rating.deleteMany({ where: { userId: user.id, episodeId, seasonId } });
  } else {
    const rating = await prisma.rating.upsert({
      where,
      create: { userId: user.id, episodeId, seasonId, value },
      update: { value },
    });
    await recordActivity({ userId: user.id, type: ACTIVITY_TYPE.RATING, episodeId, seasonId, ratingId: rating.id });
  }
  refresh();
}

// ---------- standing review ----------

const reviewSchema = z.object({
  body: z.string().trim().min(1, "Write something first").max(10_000, "Keep reviews under 10,000 characters"),
  containsSpoilers: z.boolean(),
});

export async function saveReview(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = reviewSchema.safeParse({
    body: formData.get("body"),
    containsSpoilers: formData.get("containsSpoilers") === "on",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input" };

  const { episodeId, seasonId } = await resolveTarget(formData);
  const where =
    episodeId != null
      ? { userId_episodeId: { userId: user.id, episodeId } }
      : { userId_seasonId: { userId: user.id, seasonId: seasonId! } };

  const review = await prisma.review.upsert({
    where,
    create: { userId: user.id, episodeId, seasonId, ...parsed.data },
    update: parsed.data,
  });
  await recordActivity({ userId: user.id, type: ACTIVITY_TYPE.REVIEW, episodeId, seasonId, reviewId: review.id });
  refresh();
  return { ok: true };
}

export async function deleteReview(formData: FormData) {
  const user = await requireUser();
  const id = z.string().parse(formData.get("id"));
  await prisma.review.deleteMany({ where: { id, userId: user.id } });
  refresh();
}
