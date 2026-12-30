import type { AnalyticsReport } from '@shoug-link/admin-contract/analytics';

export type Hour=NonNullable<AnalyticsReport['hourly']>[number];

const quality={
  complete:'集計済み',partial:'一部のみ',missing:'欠測',unrecorded:'未集計',
};

// The hour carries its own count and quality. Neither daily coverage nor the
// presence of a count proves that every event in that hour was observed.
export function hourlyNote(hour:Hour):string {
  const observed=hour.clicks===null?'未観測':'';
  const sampling=hour.sampled===true?'サンプリング':hour.sampled===null?'サンプリング判定不明':'';
  return [quality[hour.status],observed,sampling].filter(Boolean).join('・');
}

export function hourlyCoverage(hours:Hour[]) {
  return {
    observed:hours.filter(hour=>hour.clicks!==null).length,
    sampled:hours.filter(hour=>hour.sampled===true).length,
    samplingUnknown:hours.filter(hour=>hour.sampled===null).length,
    incomplete:hours.filter(hour=>hour.status!=='complete').length,
  };
}
