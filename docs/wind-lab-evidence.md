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
