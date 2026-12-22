from bisect import bisect_left
def _nearest(x, at):
    i = bisect_left(x, at)
    if i == len(x) or (i and at-x[i-1] <= x[i]-at):
        return i-1
    return i

def window(d, uv_index=None, baseline_index=None):
    """Archived CSV only. Identify the inclusive UV interval corresponding to the BASEM grid.

    The returned offset is diagnostic. No shifted coordinates are generated.
    """
    ui = d['uvIndex'] if uv_index is None else uv_index
    bi = d['baselineIndex'] if baseline_index is None else baseline_index
    if d.get('format') != 'csv' or not (0 <= ui < len(d['curves']) and 0 <= bi < len(d['curves'])):
        raise ValueError("没有已配对的 CSV UV 和 BASEM。")
    u,b = d['curves'][ui],d['curves'][bi]
    if (u['role']!='uv' or b['role']!='baseline' or u['chrom']!=b['chrom']
            or any(c['xunit'].lower()!='ml' or c['unit'].lower()!='mau' for c in (u,b))):
        raise ValueError("需用同一色谱的 mL 轴 UV 和 BASEM。")
    x,bx = u['x'],b['x']
    n = len(bx)
    if n<20 or n>len(x) or bx[0]!=0:
        raise ValueError("仅支持从零起始且点数不超过 UV 的 BASEM。")
    events = [v for c in d['curves'] if c['role']=='injection' and c['chrom']==u['chrom']
              and c['xunit'].lower()==u['xunit'].lower() for v in c['x']]
    if len(events)==1:
        i = _nearest(x, events[0])
    elif not events and x[0]==0 and len(x)==n:
        i = 0
    else:
        raise ValueError("缺少唯一进样标记，无法判断导出网格的起点。")
    j = i+n-1
    if j>=len(x):
        raise ValueError("UV 不覆盖基线窗口。")
    if any(x[k]<=x[k-1] or bx[k-i]<=bx[k-i-1] for k in range(i+1,j+1)):
        raise ValueError("UV 或 BASEM 存在重复或逆序坐标。")
    dx = (x[j]-x[i])/(n-1)
    event_error = abs(x[i]-events[0])/dx if events else None
    offset = x[i]-bx[0]
    drift = max(abs((x[i+k]-bx[k])-offset) for k in range(n))/dx
    err = max(abs(x[i+k]-(x[i]+dx*k)) for k in range(n))/dx
    if max(event_error or 0,drift,err)>0.05:
        raise ValueError("进样点或采样网格不一致，无法按索引关联。")
    return dict(first=i, last=j, count=n, start=x[i], end=x[j], offset=offset,
                tail=len(x)-1-j, step=dx, eventErrorPoints=event_error,
                gridErrorPoints=drift, uvGridErrorPoints=err)

