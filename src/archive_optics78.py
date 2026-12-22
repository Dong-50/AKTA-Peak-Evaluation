"""Restore row identity and re-evaluate UV amounts on fixed archive limits."""

from math import isfinite

_XML_OPTICS = {
    "extinction": ("ExtCoeff", "mg ⁻¹ ml cm ⁻¹"),
    "amount": ("ExtCoeffAmount", "mg"),
    "concentration": ("ExtCoeffConc", "mg/ml"),
}

def optical_metadata(units):
    """XML storage keys and their own units, distinct from generic amounts."""
    fields, labels, compatible = {}, {}, {}
    for key,(field,default) in _XML_OPTICS.items():
        fields[key] = field
        label = units.get(field+"Unit")
        if label in (None,""):
            label = default
        labels[key] = label.strip() if isinstance(label,str) else None
        text = "".join((labels[key] or "").lower().split())
        if key == "extinction":
            token = text.replace("⁻¹","-1").replace("−","-").replace("^","").replace("·","")
            compatible[key] = token in ("mg-1mlcm-1","ml/(mgcm)","ml/mg/cm")
        else:
            compatible[key] = text == default
    return dict(opticalFields=fields,opticalUnits=labels,opticalUnitCompatible=compatible)

def _numeric(value):
    return type(value) in (float, int) and isfinite(value) and abs(value) <= 1e30

def _path_mm(d, t):
    """Follow the selected UV monitor. Stored integration settings use cm."""
    i = t.get("curveIndex")
    if t.get("axis") != "Volume" or type(i) is not int or not 0 <= i < len(d["curves"]):
        return None
    curve = d["curves"][i]
    fields = curve.get("fields") or {}
    labels = (curve.get("unit"), curve.get("xunit"),
              (t.get("units") or {}).get("RetentionUnit", "ml"),
              fields.get("CurveDataType") or curve.get("role"))
    if tuple(str(item).lower() for item in labels) != ("mau", "ml", "ml", "uv"):
        return None
    monitor = fields.get("CurveUVInfo")
    if monitor is not None:
        if not isinstance(monitor, dict):
            return None
        norm = monitor.get("IsUVValuesNormalizedToNominalUVPathLength", False)
        if norm not in (True, False):
            return None
        mm = monitor.get("NominalUVPathLength" if norm else "UVPathLength")
    else:
        number = curve.get("number")
        table_number = t.get("fields", {}).get("CurveNumber")
        chrom = t.get("chrom")
        if number is None or table_number is None or not chrom or curve.get("chrom") != chrom:
            return None
        candidates = [record for ch in d.get("chromatograms", []) if ch.get("name") == chrom
                      for record in ch.get("integrations", [])
                      if record.get("BaseUnit") == "Volume"
                      and record.get("SourceCurveNumber") == number
                      and record.get("PeakTableNumber") == table_number]
        if len(candidates) != 1:
            return None
        cm = candidates[0].get("UVPathLength")
        mm = cm * 10 if _numeric(cm) else None
    return mm if _numeric(mm) and .01 <= mm <= 200 else None

def apply_archived_optics(d, t, rows):
    """Amend fresh fixed-limit rows only. Return the path used, in mm.

    Stored amounts are display-only. A coefficient stays on its own row.
    The input to amount() is the newly measured area and relative boundaries.
    """
    if __package__:
        from .local_table78 import amount, _single
    else:
        from local_table78 import amount, _single
    original = t["peaks"]
    if len(rows) != len(original):
        raise ValueError("固定峰回放的行数与原表不符，无法匹配逐峰消光系数。")
    compatible = optical_metadata(t.get("units") or {})["opticalUnitCompatible"]
    mm = _path_mm(d, t) if compatible["extinction"] else None
    applied = None
    for old, out in zip(original, rows):
        if isinstance(old.get("Name"), str) and old["Name"]:
            out["name"] = old["Name"]
        ec = old.get("ExtCoeff")
        if "ExtCoeff" not in old and "opticalFields" not in t:
            ec = old.get("ExtinctionCoefficient")
        if not compatible["extinction"] or not _numeric(ec) or ec <= 0:
            continue
        out["extinction"] = ec
        if mm is None or out.get("area") is None or _single(ec) == 0 or out["right"] == out["left"]:
            continue
        out.update(amount(out["left"], out["right"], out["area"], mm, ec))
        applied = mm
    return applied
