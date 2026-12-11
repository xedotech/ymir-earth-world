# Streamed 3D district preview

From the full lab, choose a curated Real District and open **Open streamed geometry preview**. On a local running frontend, the London route is /lab?previewDistrict=london_southbank; Lagos is /lab?previewDistrict=lagos_victoria_island. The normal /lab route still opens the complete lab; **Full lab** returns to its London entry point.

The preview draws snapshot-local building silhouettes and road ribbons using the snapshot's widths on flat ground. Buttons and arrow keys move the viewing focus by one 96 m cell; drag to orbit and scroll or pinch to zoom. The active 3×3 neighborhood is loaded from the same versioned geometry API tested in DISTRICT_DELTAS.md. Buildings can be picked on the canvas or in the accessible list; the inspector displays the original source ID and height. A building still present after a move retains its WebGL object and selection. Departing meshes are disposed; one canvas owns the preview. An unsupported footprint is skipped rather than filled with an invented shape. Unavailable cells are labeled and the extent edge cannot be crossed.

Attribution and snapshot identity are shown beside the viewport. Geometry that crosses a cell edge is not clipped or silently duplicated. The coverage grid is about source records, not land use or navigability; geometry may extend beyond a tile. The mode does not load a full site twin for its rendering. It is not a photorealistic viewer, full pedestrian or driving simulation, terrain model, physics result, or field-validation claim. Synthetic solver demos are still available separately in the full lab.

## Verification

Build the web bundle and run the local backend as in the main README. Then run web/scripts/smoke_district_preview.py with --api http://127.0.0.1:8000 and --chromium /path/to/chromium. The fixture serves the production bundle and routes geometry requests to the local API, without external dependencies. It checks opening from the full lab, real WebGL triangle rendering and canvas picking, keyboard/button navigation, mesh reuse across a boundary, exact failed-cell retry, stale response handling while switching districts, extent coverage, a phone-size viewport, and returning to the full lab. The separate beam regression exercises the full lab and proof downloads. These are local Chromium/SwiftShader checks, not measurements of phone or PC GPU performance.

On the tested desktop, from central London to the eastern cell the loader received a 15,827-byte delta, versus a 28,587-byte standalone eastern window. The selected source building and canvas remained the same objects. In Lagos, the phone-size viewport loaded the adjacent northern cell; the desktop exercised the far boundary, including an explicit outside-snapshot label and disabled edge movement. Exact numbers depend on snapshot version, view and navigation path.

### First-person camera

In a mapped cell, choose **First-person view**. Focus the viewport and use WASD
or arrows to move, drag to look, and press Escape to return to orbit. Keyboard
movement is required; touch-only users can still use the grid and orbit.
The camera uses the existing local metre frame, 1.7 m above the flat placeholder
ground, and moves at up to 8 m/s (no frame advances more than 0.4 m).
At a cell boundary it holds position while the next window verifies and loads;
a failed load leaves the last verified geometry visible. Empty or outside cells
block camera travel; these are coverage bounds, not physical barriers. The
camera checks the actual rendered building triangles at eye height along each
step, with 0.18 m lookahead; it does not use tile or building boxes as walls.
A cell center inside a rendered building cannot start first-person view. A
new window that encloses the current camera returns to orbit. The check is
a point-camera guard, not a body radius, doorway detector, or guarantee
against visual clipping. Missing and skipped shapes are not obstacles. This
is neither pedestrian simulation nor measured ground clearance.

The browser smoke compares two actual walls in Lagos and San Francisco
against independently computed source-polygon edge crossings, tests unobstructed
movement and retreat, checks an obstructed San Francisco spawn, and retains
the London cross-cell pause and resume test.

### Coarse terrain reference

Choose **Open terrain reference** in the streamed preview. It uses the same
canvas in a separate, orbit-only elevation view. Footprint and road meshes
are hidden without being discarded and first-person controls are disabled.
**Return to footprints** restores the geometry and its previous selection.

The optional request reads the district snapshot's existing Copernicus
GLO-90/Open-Meteo sample grid. It binds it to the exact district version;
a missing, malformed or mismatched grid does not replace the footprint view.
The source rectangle uses the stored east/south origin offset and axes,
including San Francisco's nonzero east offset. Mesh y is source elevation
minus the middle sample, with a 1:1 vertical scale. Click the mesh or use
**Sample current cell center** for the interpolated as-stored elevation
and local x/z. The two triangles per sample quad use a fixed diagonal.
No returns outside the grid; terrain availability is independent of building
record coverage. The displayed sample spacing is not the native resolution
or accuracy of the elevation product.

This is a coarse surface reference, not a surveyed ground model or a
comparison against independently measured elevation. The snapshot does not
verify its vertical datum here. No roads or buildings are draped and no
elevation is fed into first-person physics or the structural solver. The
browser acceptance checks three actual district rasters, clicked samples,
outside-grid and unavailable endpoints, and restoration of the footprint
view. Backend tests bind all six stored rasters to their version and checksum.
