# Build on Windows x64

Use Python 3.11 or newer, Pillow, the .NET Framework 4.x compiler and internet access. Run from the repository root.

```powershell
python -m pip install Pillow
python -B src/build.py --test
```

The ZIP is written to `dist`. The test runs the synthetic two-peak benchmark and exercises installation, upgrade and removal in a temporary directory.

| Entry | Purpose |
| --- | --- |
| `Peak.cs`, `Bundle.cs`, `Setup.cs` | Desktop shell, integrity checks and per-user setup |
| `reader.py`, `res.py`, `native.py` | CSV traces, PEDS/MCD results and UNICORN single-result ZIP archives |
| `compact78.py`, `library78.py` | Compressed analysis records and saved views in the local library |
| `bridge.py`, `local_*.py` | Baseline, detection, peak limits and measurements |
| `app.js`, `style.css`, `sheet78.py` | Chart interaction, comparisons and batch PNG, Excel and CSV export |
| `sample.py`, `verify.py` | Synthetic input and repeatable checks |

The project implements its own peak calculations, with UNICORN Evaluation as a reference. The app runs without UNICORN binaries. Peak selection defaults and manual edits affect reported quantities. Validate the settings for your data.
