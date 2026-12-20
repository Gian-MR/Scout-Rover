# M3 · Terrain without custom training

[Roadmap](00-master-plan.md) · [Model references](12-research-and-references.md)

**First choice to benchmark** · SegFormer-B0 ADE20K covers floor, road, grass and earth with one pretrained checkpoint. Test it before introducing a second model. Treat OFFSEG as an off-road challenger if its published RUGD weights are retrievable and suitable for local use. Neither is proven on overhead footage of RC cars.

| Observation | Additional evidence | Proposed planner behavior |
|---|---|---|
| Smooth floor or pavement | Continuous support and sufficient clearance | Low cost |
| Grass or gravel | Roughness, slope, car clearance and observed performance | Higher cost if supported, otherwise unknown |
| Shadow or reflection | Repeated views and geometry | No automatic change in blockage |
| Water, hole, abrupt edge or ambiguous height | Unresolved hazard | Exclude |
| Person, pet or moving vehicle | Current position, motion and uncertainty | Exclude swept area, pause if conflict is unresolved |

## Comparison protocol

- [ ] Assemble independent local clips of indoor floor, driveway, gravel, grass, shadows, curbs, vegetation and wet surfaces. Include high and low viewpoints. Mark sparse evaluation regions and hazard boundaries only. No model training or fine-tuning.
- [ ] Build `vision/mapping/benchmark_terrain.py`. Compare geometry alone, semantic labels alone and combined evidence on identical timestamps. Pair the existing relative depth baseline with indoor and outdoor metric checkpoints separately. Report unknown coverage alongside false free space so rejecting every pixel cannot win.
- [ ] Add `vision/mapping/traversability.js` and `01_frontend/tests/traversability.test.mjs`. Convert surface scores, obstacles, ground support and vehicle limits into blocked, unknown or finite traversal cost. Missing vehicle limits must never make a difficult surface easier to cross.
- [ ] Benchmark the strongest candidate at multiple resolutions on the Mac. Measure sustained speed and memory alongside active rover tracking. Verify model terms, offline startup and output parity before considering Core ML conversion.
- [ ] Track transient obstacles between frames, bound future occupancy with uncertainty and replan only when a clear alternative exists. Test a crossing person using recorded footage or simulation.

**Decision** · Prefer the smallest local candidate that improves route outcomes over geometry alone without increasing hazardous false clearance. If all candidates fail, restrict the supported surfaces and retain unknown space. Do not silently switch to custom training.
