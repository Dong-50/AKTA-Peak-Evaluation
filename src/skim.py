"""Decode typed peak limits from a previously stored table."""
def table_ratio(t):
    r=t["fields"].get("SkimRatio")
    if isinstance(r,(int,float)) and 1<=r<=10000:
        return float(r)
    if any("Skim" in str(p.get(k)) for p in t["peaks"] for k in ("StartPeakLimitType","EndPeakLimitType")):
        raise ValueError("原表缺少有效的 SkimRatio，无法重建切线。")
    return None

def segments(t):
    if table_ratio(t) is None:return None
    return [dict(leftType=p.get("StartPeakLimitType"),rightType=p.get("EndPeakLimitType"),
        skimK=p.get("SkimLineK"),skimM=p.get("SkimLineM")) for p in t["peaks"]]

