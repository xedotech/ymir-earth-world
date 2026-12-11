# District beam pilot and evidence

Build the frontend and run the local backend using the repository setup. Open the app with `?district=london`, or select **Lab → Lagos VI**, then choose **Discover → Airflow to structure → View test beam**. The beam is a synthetic civil test object in the reconstructed London South Bank or Lagos Victoria Island scene, not a real building. Change the section depth, run the model, then inspect the current revision and download its context-bound Proof Pack. Undo restores dimensions and invalidates the old result until rerun. The orange solver curve uses explicitly labeled 100× vertical exaggeration; the solid beam uses model dimensions.

The solver couples a simplified cavity-flow stagnation load to a cantilever. It does not use measured district wind, bidirectional fluid/structure interaction or structural inspection data. Proof Packs distinguish local solver replay from recorded chain context. Older exports remain numerical-only. Full physical validation and a live PostgreSQL upgrade are not covered.

The read-only `/api/evidence/reference/nasa-ames-b0005-v1` endpoint exposes 168 capacity observations from public B0005 laboratory records, not a calibration claim. Source attribution: [NASA Ames PCoE Battery Data Set, B. Saha and K. Goebel](https://www.nasa.gov/intelligent-systems-division/discovery-and-systems-health/pcoe/pcoe-data-set-repository/). The source MAT bytes were obtained from two identical public copies and pinned; the upstream catalog's direct archive was unavailable in the test environment. Compare only after matching specimen, protocol, units, and capacity normalization.

District lighting optimizes repeated CPU preparation, not whole-scene load time or hardware frame rate.

CFD runs use a versioned cache keyed on exact Reynolds number, grid and integration horizon. A Ghia anchor solve and an operational solve may use different integration horizons and cannot share the result. Historical v1 rows are not rewritten; an older CFD proof may not replay against the updated solver. The downstream structural numerical identity remains unchanged where the physical input force is unchanged.

The two scenes use their own local metre frames and placement checks. At the same prescribed inputs, the numerical beam run is identical; each district has its own scoped context record. This is portability of the same experiment, not evidence that local wind or structures behave the same in both cities.
