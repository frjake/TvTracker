import { getShowRecommendations } from "@/lib/tmdb";
import { ShowCard, ShowGrid } from "./ShowCard";

const COUNT = 6;

/**
 * TMDB's top "people who liked this also liked" shows for one show page. Same for every
 * viewer; the TMDB list is cached for a day. Hidden when TMDB has nothing or the call fails.
 */
export async function ShowRecommendations({ showId }: { showId: number }) {
  let results;
  try {
    results = (await getShowRecommendations(showId)).results.filter((s) => s.id !== showId).slice(0, COUNT);
  } catch {
    return null;
  }
  if (results.length === 0) return null;

  return (
    <section>
      <h2 className="mb-3 text-lg font-semibold">Recommendations</h2>
      <ShowGrid>
        {results.map((s) => (
          <ShowCard key={s.id} id={s.id} name={s.name} posterPath={s.poster_path} firstAirDate={s.first_air_date} />
        ))}
      </ShowGrid>
    </section>
  );
}
