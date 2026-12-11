# Wind and field lab: visual and numerical scope

The 3D particles and pulse under **CFD/EM** are an illustration. Their
progress percentage is animation progress, not simulated milliseconds.
The airfoil pitch follows the selected angle, including zero; the particle
paths and animated pulse are not computed solver trajectories or fields.

Use **Get solver result** for the numerical model. The lift polar and
electric-field chart show returned series from their respective packs.
Those are separate from the illustrated scene and do not establish
physical validation. A negative lift is a signed model result; its
reported 5% uncertainty is a nonnegative magnitude, not a measured
confidence interval. This change does not adjust the lift equations or
switch the field solver's boundary conditions.

The API regression cases use -4°, -2.5°, 0°, and +5.5° at 45 m/s. The
loopback smoke (`web/scripts/smoke_wind_labels.py`) requires a built web
app, a running local API and a Chromium executable. It checks the rendered
illustration disclosure, signed API results through the controls, and
both numerical charts.

## Run-bound field frames

The field chart can scrub the four samples captured by the current v1 solver
at zero-based iteration indices 70, 120, 170 and 215. It shows the 80 emitted
even spatial cells on a common within-run scale, and a cell probe shows the
rounded sample returned by the API. Shading marks the modeled slab extent,
not a measured object. The endpoints are set to zero in this implementation;
it does not have an absorbing boundary. The fixed field pulse does not depend
on the RF carrier input, which is used for the separate RF calculations.

Changing either control clears the current result and invalidates any pending
response. The chart requires the matching request inputs, run and provenance
identifiers, the known solver version and the expected finite frame layout.
The existing output digest describes claim values and checks; it does not
independently authenticate every sample in the series. The chart faithfully
renders the payload; it does not add field validation or integrity guarantees
to an exported report.

Run `web/scripts/smoke_recorded_field.py` against a local API and built web app
to compare 1,280 rendered coordinates, inspect parameter sensitivity, and
exercise wrong inputs, unsupported provenance, malformed data and late
responses.
