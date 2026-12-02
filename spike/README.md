# Phase 0 — slicer spike

Proves Bambu Studio's command-line slicer can slice headlessly with the X2D profiles and report grams, print time and bounding box. See `docs/STATUS.md` for the open unknowns.

From the repo root (venv active, see `docs/DESKTOP_SETUP.md`):

```powershell
python -m pytest spike\tests -q          # parser / flattener unit tests
python spike\profiles.py --list          # find X2D machine/process/filament profiles
python spike\make_test_models.py         # write test STLs to spike\out\models
python spike\slice_spike.py --dry-run    # show the commands
python spike\slice_spike.py --only cube_std   # core case first
python spike\slice_spike.py              # whole matrix -> spike\out\results.md
python spike\parse_outputs.py spike\out\runs\cube_std\result.3mf
```

| File | Purpose |
|---|---|
| `profiles.py` | index + flatten system profiles (`inherits` / `include` chains) |
| `make_test_models.py` | cube, overhang T, cylinder, tiny "inch" cube, two bodies, oversize |
| `slice_spike.py` | case matrix, timings, logs, summaries |
| `parse_outputs.py` | `slice_info.config` + G-code header + per-feature grams (model vs support) |
| `FINDINGS.md` | **to write**: results and go/no-go |

Everything in `spike/out/` is gitignored.
