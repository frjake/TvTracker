import { describe, expect, it } from "vitest";
import { standingUpdatesForEdit } from "@/lib/log-edits";

describe("standingUpdatesForEdit", () => {
  const entry = { rating: 85, reviewText: "Warm, funny pilot." };

  it("leaves the standing rating and review alone when only other fields change", () => {
    expect(standingUpdatesForEdit(entry, { ...entry })).toEqual({ rating: null, reviewText: null });
  });

  it("carries over a rating that was changed", () => {
    expect(standingUpdatesForEdit(entry, { ...entry, rating: 60 })).toEqual({ rating: 60, reviewText: null });
    expect(standingUpdatesForEdit({ rating: null, reviewText: null }, { rating: 70, reviewText: null })).toEqual({ rating: 70, reviewText: null });
  });

  it("carries over review text that was changed", () => {
    expect(standingUpdatesForEdit(entry, { ...entry, reviewText: "Even better on rewatch." })).toEqual({ rating: null, reviewText: "Even better on rewatch." });
  });

  it("never clears the standing values when a field is emptied", () => {
    expect(standingUpdatesForEdit(entry, { rating: null, reviewText: null })).toEqual({ rating: null, reviewText: null });
    expect(standingUpdatesForEdit(entry, { rating: 85, reviewText: "" })).toEqual({ rating: null, reviewText: null });
  });
});
