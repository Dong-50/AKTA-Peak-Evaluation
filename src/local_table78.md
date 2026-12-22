# Peak measurements

Limits in `local_table78.py` are inclusive sample indices on the integration axis. Retention follows the axis unit. UV area uses baseline-corrected signal.

For mL and mAU, the amount in mg is `area / (100 × path length × mass extinction coefficient)`. Path length is in mm and the coefficient in mL/(mg·cm). Average concentration is amount divided by the integrated volume in mL. The default path length of 2 mm and coefficient of 1 give a divisor of 200.

Run `python -B src/build.py --test` from the project root to check the synthetic example and a boundary edit.
