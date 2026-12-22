# AKTA Peak Evaluation

**We developed AKTA Peak Evaluation for local ÄKTA data analysis, with UNICORN Evaluation as a reference.**

[Download 1.0 for Windows x64](https://github.com/Dong-50/AKTA-Peak-Evaluation/releases/download/v1.0/AKTA-Peak-Evaluation-1.0-Windows-x64.zip) · [Build from source](src) · [Noncommercial use only](LICENSE)

Open supported Cytiva UNICORN **`.res` files (PEDS/MCD)** or **CSV exports with three header rows**. Review peaks against collected fractions, compare runs and export a finished figure in one Windows app. No UNICORN installation, instrument connection or data upload is required for analysis. English and Chinese are built in.

![Synthetic UV chromatogram with fraction marks, editable limits and a quantitative peak table](peaks.png)

## Peak analysis and review

The built-in engine calculates retention, baseline-corrected area, height, width at half height, amount and concentration. When comparing results, match the sampling grid, baseline, peak limits and settings.

**From files to figures**

| Task | In AKTA Peak Evaluation |
| --- | --- |
| Revisit a run | Open exported files directly or import a folder. Browse by year and month with UV previews. Choose **View Only** to skip the library. |
| Set one boundary | Drag an edge while reading mL and mAU. Turn **Snap on Drag** on to land on a fraction boundary, or off for a free cut. |
| Measure part of a peak | Place two **Data Points** and drag either marker. Read the baseline-corrected area between them without changing the peak limits. |
| Compare runs | Set visibility, color and line width per run. **Auto Fit** scales the visible traces over the selected X range. Click again to restore the previous scale. |
| Align UV baselines | In **Compare**, **Align Baselines** sets each trace to zero using a stable starting interval, its first visible point or a custom range. **XY Graph** and image exports follow the alignment. Peak measurements stay unchanged. |
| Label peaks | In **XY Graph**, draw a box around the peaks. Each visible trace gets an X label at its highest peak in the box. Drag labels and add optional leader lines. |
| Arrange a figure | Adjust axes, ticks, typography and line weights. Drag a single trace’s title or a comparison legend beyond the axes. Resize either in points. Pan, zoom or use **Reset View** to see the whole figure. |
| Export | Save a tightly cropped SVG or 600 dpi PNG with all visible annotations, independent of preview zoom. Batch-export presentations separately or as an overlay at a common aspect ratio. |

![XY Graph with four labeled peaks on two synthetic traces and a legend outside the axes](figure.png)

<details>
<summary>View the exported figure · 600 dpi PNG · 4175 × 2200 px</summary>

![Two synthetic runs with labeled peak positions and an external legend](xy-export.png)

</details>

## On a 120,001-point trace

| Read CSV | First integration | Repeat | Edit a boundary |
| ---: | ---: | ---: | ---: |
| 188 ms | 111 ms | 16 ms | 2.4 ms |

Backend medians from six warm runs on one Windows x64 machine using the [synthetic benchmark](src/verify.py). Startup and screen rendering are excluded.

## How Amount is calculated

**Amount (mg) = baseline-corrected UV area (mAU·mL) ÷ (100 × path length in mm × mass extinction coefficient in mL/(mg·cm)).**

With the default 2 mm path and a coefficient of 1, an area of 200 mAU·mL gives 1 mg. The [calculation](src/local_table78.py) computes the mean concentration first, then multiplies it by peak volume.

## Start here

1. Unzip the download and run **AKTA Peak Evaluation 1.0 Setup.exe**. Setup downloads and verifies [runtime components](THIRD_PARTY.md). Windows needs the [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/). The installer is unsigned.
2. In **Results**, double-click **Synthetic Peaks** or choose **CSV / RES**. RES files open in read-only mode.
3. Check UV path length and extinction coefficient before reporting amounts. Review automatic peak limits against the trace.

The library stores local copies. A saved workspace can contain the original data. Share the release ZIP, never a working folder.

## Authors · 作者

1. Yidong Liu　[0009-0001-4400-7306](https://orcid.org/0009-0001-4400-7306)
2. Jiachen Li　[0009-0005-4611-1587](https://orcid.org/0009-0005-4611-1587)

Tsinghua University · [Cite this software](CITATION.cff)

Source available for noncommercial use. This project has no affiliation with or endorsement from Cytiva.
