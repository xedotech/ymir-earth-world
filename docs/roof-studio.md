# Rooftop solar design

## Try an editable building

1. In **Real District**, choose a curated district and open **Design a rooftop array**. If you already inspected an eligible building, choose **Design on selected roof**. The editor opens a separate model of that building. The original district and its illustrated roof decorations stay unchanged.
2. For the example, choose the San Francisco YMCA footprint, ID `osm_193054131`. Keep the 1,000 mm edge margin and 50 mm panel gap, leave rotation unchecked and select **Build grid**. Dimensions and margins are editable design assumptions. Neither default is a code requirement.
3. Select **Plan** to look down on the roof. Click a panel to remove it. Click its dashed outline to restore it. The canvas also supports arrow keys and Enter. Drag to orbit and scroll to zoom. **Undo** retains up to 30 recent edits. Changing the grid resets exclusions when you rebuild.
4. Enter the battery capacity and daily electricity use, then **Run energy comparison**. Both runs use the same demand, modeled weather, district grid availability and battery. The reference removes the array. Read the energy result as a scenario for June 2026.
5. Save the design before leaving the district or switching buildings. Use **Open design** in the original district to load either the editable JSON or the inputs from a roof Proof Pack. Recalculate to get fresh results. Reopening a proof in the editor does not authenticate its exported claims. Run `uv run ymir verify <proof.json>` with matching source and data to check those claims independently.

## What the exports contain

| Artifact | Contents and reuse |
| --- | --- |
| Design JSON | A footprint reference, orientation, gap, margin, removed slot indices, grid digest, load and storage. A changed grid or stale footprint cannot silently remap exclusions. |
| Proof Pack | Normalized site and equipment inputs, source reference, design and grid hashes, calculated quantities and model checks. Exact reruns require the same district snapshot, module definition and solver. |
| GLB | A metric building volume plus one named, horizontal surface per active module envelope. X points east, Y up and Z south. The building base is at local zero. Scene metadata includes the district offset, removed slots, footprint and source information. A 1 mm graphics offset prevents coplanar surfaces from flickering. It represents no mounting hardware. |

## Scope and evidence

The six bundled districts contain 1,054 building records. The screening run found 975 labeled flat, including 852 footprints with at least two module slots under the default settings. Nine rings failed geometric validation, 106 yielded no slots and eight fit a single module. This is a count of mapped outlines. A single property can have several outlines. Roof shape can also be a default where the map has no roof information.

| District | Flat records | At least two slots |
| --- | ---: | ---: |
| San Francisco | 137 | 111 |
| Lagos | 111 | 106 |
| London | 130 | 68 |
| São Paulo | 198 | 174 |
| Sydney | 199 | 194 |
| Tokyo | 200 | 199 |

Footprints are from © OpenStreetMap contributors, [ODbL](https://www.openstreetmap.org/copyright). Keep attribution with exported geometry. The reference [REC Alpha Pure-R datasheet](https://www.recgroup.com/sites/default/files/2025-01/Web_DS_REC_Alpha_Pure-R_EN.pdf#page=2) supplies the 420 W class, nominal dimensions and dimensional tolerances. Each envelope uses the maximum documented width and length. A centered, axis-aligned grid checks every expanded rectangle against a simple polygon, including concave edges. There is no search for a maximum-capacity arrangement. The editor supports one exterior ring per footprint. It does not infer internal openings or rooftop equipment.

Power uses active panel count. Two designs with different removed locations but the same number of panels can yield identical energy values and distinct design identities. The engine uses a generic monocrystalline silicon thermal model, horizontal modules, generated sunlight, a modeled grid schedule, initially charged storage and no diesel. Surplus may be curtailed. Generation alone does not establish energy delivered to the building. The ± figures show sensitivity to the 3% power spread only. Results remain **NOT_YET_CALIBRATED**. Confirm geometry, roof use, obstructions, shading, access, structural capacity, electrical design and local requirements separately before any construction decision.

The browser check in `scripts/check_roof_studio.py` edits a roof by keyboard and pointer, validates the exported GLB triangle areas and every slot position, reruns the proof and restores both file types. The Windows smoke test edits a module and verifies its comparison separately in WebView2.
