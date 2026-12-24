# AKTA Peak Evaluation

**We developed AKTA Peak Evaluation for local ÄKTA data analysis, with UNICORN Evaluation as a reference.**

[Download 1.0 for Windows x64](https://github.com/Dong-50/AKTA-Peak-Evaluation/releases/download/v1.0/AKTA-Peak-Evaluation-1.0-Windows-x64.zip) · [Build from source](src) · [Noncommercial use only](LICENSE)

Open supported Cytiva UNICORN **single-result ZIP archives**, **`.res` files (PEDS/MCD)** or **CSV exports with three header rows**. Review peaks against collected fractions, compare runs and export a finished figure in one Windows app. No UNICORN installation, instrument connection or data upload is required for analysis. English and Chinese are built in.

![Synthetic UV chromatogram with fraction marks, editable limits and a quantitative peak table](peaks.png)

## A library for everyday comparisons

Star a reference run once and find it across months in **Favorites**. Make a copy to try different peak limits without changing the saved analysis. Each copy has its own layout and shares the original signal data.

![Results with favorites, a UV preview and the right-click menu for a synthetic reference run](results.png)

Select a date, Shift-click a range, or press **Ctrl+A** to select the filtered list. Right-click to compare, export or move the selection to the **Recycle Bin**. Results stay there until you restore or permanently delete them. Both actions work in batches without a confirmation dialog. The Delete key never removes a result.

## Peak analysis and review

The built-in engine calculates retention, baseline-corrected area, height, width at half height, amount and concentration. When comparing results, match the sampling grid, baseline, peak limits and settings.

**From files to figures**

| Task | In AKTA Peak Evaluation |
| --- | --- |
| Revisit a run | Open exported files directly or import a folder. Browse by year and month with UV previews. Choose **View only** to skip the library. |
| Organize results | Use **F2** to rename and **Ctrl+X / C / V** to cut, copy and paste between folders. |
| Edit a run | Click a peak to select it, click again to deselect, or press **Delete** to exclude selected peaks. Press **Ctrl+S** to save peak edits, layout and **Figure Studio** settings. |
| Set peak limits | Drag a limit directly. **Snap Edges** aligns detected and dragged limits to the nearest valid fraction boundaries by default. Turn it off for a free cut. |
| Integrate a whole peak | Choose **Find Peak** and draw a box around a cluster of local maxima. The selection becomes one integrated peak. Press **Ctrl+Z** to undo. |
| Measure part of a peak | Place two **Data Points** and drag either marker. Read the baseline-corrected area between them without changing the peak limits. |
| Compare runs | Choose visible traces in **Curve Selection**. Set color, line width and pattern in **Curve Style**. **Home** → **Auto Fit** fits the visible traces to the selected X range. Click again to restore the previous scale. |
| Align UV baselines | In **Compare**, **Align Baselines** sets each trace to zero using a stable starting interval, its first visible point or a custom range. **Figure Studio** and image exports follow the alignment. Peak measurements stay unchanged. |
| Label peaks | In **Figure Studio**, draw a box around the peaks. Each visible trace gets an X label at its highest peak in the box. Drag labels and add optional leader lines. |
| Arrange a figure | Adjust axes, ticks, typography and line weights. Drag a single trace’s title or a comparison legend beyond the axes. Resize either in points. Pan, zoom or use **Reset View** to see the whole figure. |
| Export figures | Save a tightly cropped SVG or 600 dpi PNG with all visible annotations, independent of preview zoom. Choose a preset or custom aspect ratio for **Presentation** and batch PNG exports. Export separate images or a single overlay. |
| Export tables | In **Batch Export**, save one Excel (`.xlsx`) or CSV file per run. Choose the signals and use the full range or a custom X range. |

![Figure Studio with four labeled peaks on two synthetic traces and a legend outside the axes](figure.png)

<details>
<summary>View the exported figure · 600 dpi PNG · 4175 × 2200 px</summary>

![Two synthetic runs with labeled peak positions and an external legend](xy-export.png)

</details>

## On a 120,001-point trace

| Read CSV | First integration | Repeat | Edit a boundary |
| ---: | ---: | ---: | ---: |
| 160 ms | 76 ms | 11.7 ms | 1.7 ms |

Backend medians from six warm runs on one Windows x64 machine using the [synthetic benchmark](src/verify.py). Startup and screen rendering are excluded.

## How Amount is calculated

**Amount (mg) = baseline-corrected UV area (mAU·mL) ÷ (100 × path length in mm × mass extinction coefficient in mL/(mg·cm)).**

With the default 2 mm path and a coefficient of 1, an area of 200 mAU·mL gives 1 mg. The [calculation](src/local_table78.py) computes the mean concentration first, then multiplies it by peak volume.

## Start here

1. Unzip the download and run **AKTA Peak Evaluation 1.0 Setup.exe**. Setup downloads and verifies [runtime components](THIRD_PARTY.md). Windows needs the [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/). The installer is unsigned.
2. In **Results**, double-click **Synthetic Peaks** or choose **ZIP / RES / CSV**. Open a UNICORN result ZIP directly without unpacking it. The archive must contain `Result.xml`, chromatogram XML and full-resolution curve data.
3. Check UV path length and extinction coefficient before reporting amounts. Review automatic peak limits against the trace.

**Upgrading an existing library?** Back it up before using Favorites or the Recycle Bin. Older builds cannot open the updated library format.

**Keep your original files.** The local library stores only the signals and metadata needed for analysis, plus saved peak edits, layout and figure settings. A saved workspace can contain your data. Share the release ZIP, never a working folder.

## Authors · 作者

1. Yidong Liu　[0009-0001-4400-7306](https://orcid.org/0009-0001-4400-7306)
2. Jiachen Li　[0009-0005-4611-1587](https://orcid.org/0009-0005-4611-1587)

Tsinghua University · [Cite this software](CITATION.cff)

Source available for noncommercial use. This project has no affiliation with or endorsement from Cytiva.
