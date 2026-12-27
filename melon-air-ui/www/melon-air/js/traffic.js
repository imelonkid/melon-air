// mu300dash.traffic_get has nested counters. The status summary is flat.
export function trafficSummary(data) {
  const { cap, cycle, today } = data;
  return {
    cap: cap?.bytes ?? (typeof cap === 'number' ? cap : null),
    cut: cap?.cut == null ? null : Number(cap.cut),
    used: cycle?.used ?? data.used,
    remaining: cap?.remaining ?? data.remaining,
    warn: cap?.warn ?? data.warn,
    day: data.reset_day ?? data.day,
    today: today?.rx != null && today.tx != null ? today.rx + today.tx : typeof today === 'number' ? today : null
  };
}
