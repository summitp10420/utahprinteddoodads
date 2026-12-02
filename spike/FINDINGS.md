# Phase 0 findings: Bambu Studio CLI slicer spike

Run on 2026-12-01 on the owner's Windows desktop (Windows 11, Intel i7-1165G7 4-core, 16 GB RAM, Python 3.14.3) with **Bambu Studio 2.9.2.62**.

## Verdict: GO

Bambu Studio's CLI slices headlessly with the official X2D system profiles and returns grams, print time and per-object bounding boxes. Supports, layer presets, infill/wall overrides, auto-orient, cloning N copies and arranging them all work. Small parts take 1–3 s, and a 1.3M-triangle mesh takes about 76 s. OrcaSlicer isn't needed for the POC.

**One thing doesn't work: anything that uses a second filament** (clean supports on the second nozzle, multi-color). The CLI crashes. Both features are deferred past the POC already, so this doesn't block the build. See "Open problem" below.

## X2D profiles (exact names)

| Kind | Name | Notes |
|---|---|---|
| Machine | `Bambu Lab X2D 0.4 nozzle` | Other "X2D 0.4 nozzle template …" entries are G-code fragments, not printers (now filtered out). |
| Process `draft_024` | `0.24mm Standard @BBL X2D` | **There is no 0.28 mm process for the X2D 0.4 nozzle.** 0.24 is the coarsest. |
| Process `standard_020` | `0.20mm Standard @BBL X2D` | |
| Process `fine_012` | `0.12mm High Quality @BBL X2D` | not "Fine" |
| Filament | `Bambu PLA Basic @BBL X2D 0.4 nozzle` | filament_id `GFA00` |

All X2D processes: 0.08/0.12/0.16/0.20 High Quality, 0.16/0.20/0.24 Standard.

**Build volume** (from the machine profile):
- Extruder 1 (direct drive): 256 × 256 × **261** mm (PLAN said 260; fixed in PLAN.md and SCHEMA.md).
- Extruder 2 (Bowden): X 20.5–256, so 235.5 × 256 × 256 mm. That matches PLAN's dual-nozzle volume.
- `physical_extruder_map = [1, 0]`, `master_extruder_id = 1`.

**Doc correction:** the preset key `draft_028` became `draft_024` in SCHEMA.md because the 0.28 profile doesn't exist. (Faking 0.28 by overriding `layer_height` on the 0.24 profile is possible, but untested and off Bambu's tuned path. I don't recommend it.)

## Working command

```
"C:\Program Files\Bambu Studio\bambu-studio.exe" --debug 2 --slice 0
  --load-settings "<machine.json>;<process.json>"
  --load-filaments "<filament.json>"
  [--orient 1] [--arrange 1] [--clone-objects N]
  --outputdir <dir> --export-3mf result.3mf
  <model.stl>
```

- **Profiles must be flattened** (resolve `inherits` into one standalone JSON; `spike/profiles.py` does this). If you pass the raw system files, the CLI still reports "Success." but gives **0 g**: it doesn't resolve `inherits`, so filament density is missing. The worker must treat 0 g as a failure. The spike runner now does.
- Overrides (infill, walls, supports) go into the process JSON. `sparse_infill_density: "40%"`, `wall_loops: "4"`, `enable_support: "1"`, `support_type: "normal(auto)" | "tree(auto)"` all work.
- `--orient 1`: auto-orient works. The T was rotated 90° about X to lie flat and needed no supports (695 s vs 1500 s with tree supports).
- `--clone-objects N --arrange 1`: works. N copies are arranged on the plate.
- **Max copies per plate:** run with a large N, `--arrange 1` and **no `--slice`**. The exported 3MF lists object instances per plate in `Metadata/model_settings.config`, and copies that don't fit overflow onto plate 2. 150 × 20 mm cubes gave `[110, 40]` in about 4 s. Plate 1's count is `max_per_plate`.
- **`--help` prints nothing**, even with redirected handles, and the app's logs are encrypted. Option names came from strings inside `BambuStudio.dll`. Options seen there include `--filament-map`, `--filament-map-mode`, `--load-filament-ids`, `--skip-objects`, `--allow-rotations`, `--min-save`, `--export-slicedata`, `--load-slicedata`, `--export-settings`, `--export-png`, `--no-check`, `--allow-newer-file`, `--ensure-on-bed`, `--convert-unit`, `--scale`, `--rotate`, `--rotate-x`, `--rotate-y`, `--curr-bed-type`, `--assemble`, `--load-assemble-list`.

## Where the numbers come from

**`<outputdir>/result.json`** (written by the CLI) is the best source. `parse_outputs.parse_result_json()` reads it:

| Field | Meaning |
|---|---|
| `return_code`, `error_string` | `0` "Success."; `-50` "One of the plate is empty or has no object fully inside it" (model off the plate / too big); `-100` "Failed slicing the model". A crash returns process exit code `0xC0000005` with no result.json. |
| `sliced_plates[].filaments[].total_used_g` | unrounded grams per filament |
| `sliced_plates[].total_predication` | total print time in seconds, including about 287 s of start G-code ("Custom": heating, calibration) |
| `sliced_plates[].main_predication` | model-only time in seconds |
| `sliced_plates[].feature_type_times` | seconds per feature |
| `sliced_plates[].objects[].bbox` | per object: `width` = X, `depth` = Y, `height` = Z (mm), plus position |
| `sliced_plates[].warning_message` | slicer warnings |

- `Metadata/slice_info.config` in the 3MF has the same time and weight, but weight is rounded to 0.01 g (the 1 mm cube reads 0.00 g).
- **Model vs. support grams:** result.json has no split. The G-code per-feature extrusion parser (`parse_outputs.split_model_support`) works: on the T, auto supports = 3.46 g and tree supports = 1.37 g, while model grams stayed 3.25 g in all three cases. The G-code split totals about 2% below the slicer's grams (it counts net extrusion only), so use result.json for `grams_total` and the G-code split only to apportion it.

## Results (20 mm cube / T overhang / etc., PLA Basic)

| case | ok | elapsed s | time s | grams | support g | note |
|---|---|---|---|---|---|---|
| cube_std (0.20 Standard) | PASS | 1.3–7 | 828 | 3.656 | 0 | core case |
| cube_draft_024 | PASS | ~2 | 760 | 3.725 | 0 | |
| cube_fine_012 | PASS | ~2 | 1294 | 3.504 | 0 | |
| cube 40% infill, 4 walls | PASS | ~3 | 906 | 6.245 | 0 | |
| T, no supports | PASS | ~1–6 | 1200 | 3.316 | 0 | |
| T, auto supports | PASS | ~1.5 | 1441 | 6.836 | 3.464 | |
| T, tree supports | PASS | ~2–9 | 1500 | 4.705 | 1.366 | |
| T, auto-orient | PASS | ~1.4 | 695 | 3.312 | 0 | laid flat, no supports needed |
| cube × 4 copies | PASS | ~1–8 | 1583 | 14.625 | 0 | 4 × 3.656 g exactly |
| cube × 150, arrange only | PASS | ~4–9 | – | – | – | 110 on plate 1, 40 overflow |
| cylinder d30 × 80 | PASS | ~3–5 | 2275 | 19.094 | 0 | |
| sphere, 327k triangles (16 MB) | PASS | 26–37 | 4967 | 70.4 | 0 | |
| sphere, 1.31M triangles (65 MB) | PASS | 76 | 4958 | 70.4 | 0 | peak RSS ~540 MB |
| 1 mm cube (inch-units case) | PASS | ~1.2 | 324 | 0.001 | 0 | slices; the intake filter must catch it |
| two bodies in one STL | PASS | ~1–6 | 778 | 3.556 | 0 | sliced as one object |
| 300 mm cube | clean fail | ~0.3–1 | – | – | – | rc −50, clear error message |
| clean supports (filament 2) | **CRASH** | ~7–17 | – | – | – | see below |

Elapsed time varies 2–5× between runs on this machine (other desktop load). Plan around 20–90 s for real customer files.

Reproduce: `python spike/make_test_models.py` then `python spike/slice_spike.py` → `spike/out/results.md`.

## Open problem: second filament crashes the CLI

Any slice that **uses filament 2** crashes bambu-studio.exe with an access violation (`0xC0000005` in `BambuStudio.dll`, from the Windows Application event log). Loading two filaments is fine as long as only filament 1 is used.

Crashes on the X2D:
- supports on filament 2 (`support_filament` and/or `support_interface_filament` = 2), with or without the prime tower
- two objects assigned to filaments 1 and 2 with `--load-filament-ids 1,2` (plain multi-color, no supports)
- with `--filament-map 1,2`, `--filament-map-mode Manual`, or `filament_map` / `filament_map_mode` / `filament_nozzle_map` / `filament_map_2` / `filament_volume_map` sized for 2 filaments in the config (all confirmed to reach the project config)
- with `flush_multiplier` / `flush_volumes_matrix` / `flush_volumes_vector` sized for 2 extruders × 2 filaments
- with `Bambu Support For PLA` as filament 2 instead of PLA Basic
- slicing a 3MF project (CLI-exported, `support_filament` edited to 2) instead of an STL

Also crashes on the **H2D** profile. The single-nozzle **A1** returns rc −100 "Failed slicing the model". So this is the CLI's multi-filament path with our flattened profiles, not anything X2D-specific.

**Impact:** clean supports and multi-color are both already deferred past the POC. Until this is solved, the quote form must not offer clean supports (`spec_selections.clean_supports` stays false).

**Next things to try (post-POC, or sooner if you want clean supports):**
1. **Cheapest test (about 5 minutes of your time):** in the Bambu Studio GUI, load `spike/out/models/overhang_t.stl` on the X2D, add a second PLA Basic filament, turn on tree supports with support/interface filament = 2, and **save the project (don't slice)** as `spike/out/gui_clean_supports.3mf`. If the CLI can slice a GUI-authored project, the fix is to build the project the way the GUI does.
2. Retry after the next Bambu Studio update.
3. OrcaSlicer CLI. Needs installing (your OK first), and X2D profile support in Orca is unconfirmed.

## Other notes for later phases

- **Pricing input (Phase 3/5):** `total_predication` includes about 5 min of fixed per-plate start-up. PLAN prices N copies as N × single-part price, so that start-up time gets charged N times. It's small, but worth a decision when building the quote (for example, price from `main_predication` plus a one-time plate overhead). I haven't changed the pricing formula.
- **Exported 3MF:** `slice_info.config` has an empty `printer_model_id`. Check in Phase 3 that the operator can open the worker's sliced 3MF in Bambu Studio and print it. Re-slicing in the GUI is the fallback.
- The CLI centers a single object on the plate. "As uploaded" orientation is preserved without `--orient`.
- An error string in the DLL ("can not load 3mf when set loaded_filament_ids or clone_objects") says `--clone-objects` can't be combined with loading a 3MF (not tested), so uploaded 3MF quantities need another approach in Phase 3. One option is to export the meshes and re-run.
- Peak memory stays under 600 MB, so running one slice at a time on this machine is fine.
