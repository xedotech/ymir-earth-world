import assert from "node:assert/strict";
import { test } from "node:test";
import {
  derivePhotorealisticTileState,
  summarizeTileLoadFailure,
} from "../src/components/photorealisticHelpers.ts";

const attributedView = {
  hasToken: true,
  fatalError: null,
  visibleContentTiles: 4,
  totalLoadedContentTiles: 4,
  failedTilesCount: 0,
  googleAttributionVisible: true,
  timedOutWithNoContent: false,
  viewReady: false,
};

test("an attributed coarse view reports refinement until the current detail target is met", () => {
  assert.equal(derivePhotorealisticTileState(attributedView), "refining_tiles");
  assert.equal(derivePhotorealisticTileState({ ...attributedView, viewReady: true }), "live_tiles");
});

test("a session tile failure remains visible beside already rendered content", () => {
  assert.equal(
    derivePhotorealisticTileState({ ...attributedView, failedTilesCount: 30, viewReady: true }),
    "live_tiles_with_errors",
  );
  assert.equal(
    derivePhotorealisticTileState({ ...attributedView, failedTilesCount: 30, googleAttributionVisible: false }),
    "tiles_visible_no_attribution",
  );
});

test("a completely unsuccessful tile load enters the provider error state", () => {
  const emptyView = { ...attributedView, visibleContentTiles: 0, totalLoadedContentTiles: 0 };
  assert.equal(derivePhotorealisticTileState(emptyView), "loading");
  assert.equal(derivePhotorealisticTileState({ ...emptyView, failedTilesCount: 1 }), "provider_error");
  assert.equal(derivePhotorealisticTileState({ ...emptyView, timedOutWithNoContent: true }), "provider_error");
});

test("tile errors expose the class and HTTP code without provider URLs or bodies", () => {
  assert.equal(
    summarizeTileLoadFailure("Request has failed. Status Code: 429. Response: https://example.com/tile?session=test-private-value"),
    "A tile request failed (HTTP 429).",
  );
  assert.equal(summarizeTileLoadFailure("Failed to fetch https://example.com/private"), "A tile request encountered a network error.");
  assert.equal(summarizeTileLoadFailure("Unexpected test-private-value"), "A tile failed to load.");
  assert.equal(summarizeTileLoadFailure(undefined), "A tile failed to load.");
});
