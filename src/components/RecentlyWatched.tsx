import Image from "next/image";
import Link from "next/link";
import { dateKey, formatDate } from "@/lib/dates";
import { recentlyLoggedShows } from "@/lib/recent";
import { imageUrl } from "@/lib/tmdb";
import { ShowGrid } from "./ShowCard";

/**
 * "Recently watched" — the user's 12 most recently logged shows. Hidden until something is
 * logged. Each card has separate links: poster and name → show, episode → episode page,
 * date → that day in the user's log.
 */
export async function RecentlyWatched({ userId }: { userId: string }) {
  const entries = await recentlyLoggedShows(userId, 12);
  if (entries.length === 0) return null;

  return (
    <section>
      <h2 className="mb-3 text-lg font-semibold">Recently watched</h2>
      <ShowGrid>
        {entries.map((e) => {
          const { show, seasonNumber, episodeNumber } = e.episode;
          const showHref = `/show/${show.id}`;
          const poster = imageUrl(show.posterPath, "w342");
          return (
            <div key={show.id} className="min-w-0">
              <Link href={showHref} className="group block" aria-label={show.name}>
                <div className="aspect-[2/3] overflow-hidden rounded-md border border-line bg-surface">
                  {poster ? (
                    <Image
                      src={poster}
                      alt=""
                      width={342}
                      height={513}
                      className="h-full w-full object-cover transition-transform group-hover:scale-[1.02]"
                    />
                  ) : (
                    <div className="flex h-full items-center justify-center p-2 text-center text-xs text-muted">{show.name}</div>
                  )}
                </div>
              </Link>
              <Link href={showHref} className="mt-1.5 block truncate text-sm font-medium hover:underline">
                {show.name}
              </Link>
              <p className="mt-0.5 text-xs text-muted">
                <Link
                  href={`${showHref}/season/${seasonNumber}/episode/${episodeNumber}`}
                  className="hover:text-foreground hover:underline"
                  title={e.episode.name}
                >
                  S{seasonNumber}E{episodeNumber}
                </Link>
                {" · "}
                <Link href={`/log#day-${dateKey(e.watchedAt)}`} className="hover:text-foreground hover:underline">
                  {formatDate(e.watchedAt)}
                </Link>
              </p>
            </div>
          );
        })}
      </ShowGrid>
    </section>
  );
}
