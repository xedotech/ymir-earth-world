# Microgrid output attribution

`solar_fraction_pct` is a legacy API field. It represents the combined
modeled contribution of PV and battery discharge to total load, not a
measurement of the fraction delivered by solar generation in the run.
The dispatch starts with an opening state of charge whose energy source
is not specified. That inventory can supply load before any in-window PV
could have charged the battery. Do not add the PV + battery measure to
other output fields or use it as a renewable-energy certificate.

The dispatch and quote/underwriting math, historic field name and unchanged
simulation/proof identifiers are preserved. Presentation distinguishes
the combined quantity, the requested model horizon, and the opening
inventory. Results remain modeled rather than field validated.

The quote's legacy `reliability_72h_blackout_pct` field reports served
energy across the 30-day modeled run, which includes a 72-hour cloud and
grid stress interval. It does not isolate served energy in that interval.
