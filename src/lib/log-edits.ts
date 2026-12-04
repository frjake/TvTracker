// Pure rule for what editing a diary entry does to the user's standing rating/review
// (tested in tests/log-edits.test.ts).

interface EntryValues {
  rating: number | null;
  reviewText: string | null;
}

/**
 * Editing a log entry only carries a rating or review over to the episode when that field was
 * actually changed to a non-empty value. Re-saving an old entry (e.g. to fix its date) must not
 * overwrite a newer rating or review with the entry's stale copy; clearing a field never
 * deletes the standing one. Null means "leave the standing value alone".
 */
export function standingUpdatesForEdit(before: EntryValues, after: EntryValues): EntryValues {
  return {
    rating: after.rating != null && after.rating !== before.rating ? after.rating : null,
    reviewText: after.reviewText && after.reviewText !== before.reviewText ? after.reviewText : null,
  };
}
