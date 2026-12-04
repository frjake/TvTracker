import Image from "next/image";
import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { formatDate } from "@/lib/dates";
import { HALF_LIFE_DAYS, LENGTH_CAP, LENGTH_POWER, RATING_DOUBLING, SEED_COUNT } from "@/lib/recommend";
import { seedDetailsFor } from "@/lib/recommendations";
import { imageUrl } from "@/lib/tmdb";

export const metadata = { title: "Dev stats" };

/** Developer view of the signed-in user's own numbers. For now: recommendation seeds. */
export default async function DevStatsPage() {
  const user = await requireUser("/settings/dev-stats");
  const seeds = await seedDetailsFor(user.id);

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <nav className="text-sm text-muted">
        <Link href="/settings" className="hover:underline">Settings</Link>
        <span className="mx-2">/</span>
        <span className="text-foreground">Dev stats</span>
      </nav>
      <h1 className="text-2xl font-semibold tracking-tight">Dev stats</h1>

      <section className="card flex flex-col gap-3">
        <h2 className="font-semibold">Recommendation seeds</h2>
        <p className="text-sm text-muted">
          The {SEED_COUNT} heaviest logged shows drive “Recommended for you” (fewer if fewer are logged). Weight = the sum over a
          show&apos;s log entries of 0.5<sup>days ago ÷ {HALF_LIFE_DAYS}</sup>, ÷ min(episodes, {LENGTH_CAP})<sup>{LENGTH_POWER}</sup>,
          × 2<sup>(your rating − 50) ÷ {RATING_DOUBLING}</sup>. Watched marks add no weight.
        </p>

        {seeds.length === 0 ? (
          <p className="text-sm text-muted">No seeds yet — log an episode to get recommendations.</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-line">
            <table className="w-full text-sm">
              <thead className="bg-surface text-left text-xs uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-3 py-2">#</th>
                  <th className="px-3 py-2">Show</th>
                  <th className="px-3 py-2 text-right">Weight</th>
                  <th className="px-3 py-2 text-right">Log entries</th>
                  <th className="px-3 py-2 text-right">Episodes</th>
                  <th className="px-3 py-2 text-right">Length factor</th>
                  <th className="px-3 py-2">Last logged</th>
                  <th className="px-3 py-2 text-right">Your rating</th>
                  <th className="px-3 py-2 text-right">Multiplier</th>
                </tr>
              </thead>
              <tbody>
                {seeds.map((s, i) => {
                  const poster = imageUrl(s.posterPath, "w92");
                  return (
                    <tr key={s.showId} className="border-t border-line">
                      <td className="px-3 py-2 tabular-nums text-muted">{i + 1}</td>
                      <td className="px-3 py-2">
                        <Link href={`/show/${s.showId}`} className="flex items-center gap-2 font-medium hover:underline">
                          <span className="w-6 shrink-0">
                            {poster ? <Image src={poster} alt="" width={92} height={138} className="rounded" /> : <span className="block aspect-[2/3] rounded bg-background" />}
                          </span>
                          {s.name}
                        </Link>
                      </td>
                      <td className="px-3 py-2 text-right font-semibold tabular-nums">{s.weight.toFixed(3)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{s.logCount}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{s.episodes}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-muted">×{s.lengthFactor.toFixed(3)}</td>
                      <td className="px-3 py-2 text-muted">{formatDate(s.lastLogged)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{s.rating != null ? `${Math.round(s.rating)}%` : "—"}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-muted">×{s.ratingFactor.toFixed(2)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
