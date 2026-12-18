const shanghai = 8 * 3600000;
const day = 86400000;

export function localTime(timestamp) {
  return new Date(timestamp + shanghai).toISOString().slice(0, 19).replace('T', ' ');
}

export function nextTime(time, weekdays, now) {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time) || !Array.isArray(weekdays) || !weekdays.length ||
      !weekdays.every(value => Number.isInteger(value) && value >= 1 && value <= 7)) throw new Error('请给出北京时间 HH:mm 和星期（周一为 1，周日为 7）。');
  const [hour, minute] = time.split(':').map(Number);
  let candidate = Math.floor((now + shanghai) / day) * day - shanghai + (hour * 60 + minute) * 60000;
  while (candidate <= now || !weekdays.includes(new Date(candidate + shanghai).getUTCDay() || 7)) candidate += day;
  return candidate;
}

export function schedule(params, now) {
  if ([params.afterSeconds, params.at, params.time].filter(value => value != null).length !== 1) throw new Error('请只选择一种时间。');
  if (params.time != null) {
    const weekdays = params.weekdays ?? [1, 2, 3, 4, 5, 6, 7];
    return { due: nextTime(params.time, weekdays, now), repeat: JSON.stringify({ time: params.time, weekdays }) };
  }
  if (params.weekdays != null) throw new Error('重复提醒请指定 time。');
  let due;
  if (Number.isInteger(params.afterSeconds) && params.afterSeconds > 0) due = now + params.afterSeconds * 1000;
  else if (/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d)?$/.test(params.at)) {
    const local = params.at.replace('T', ' ');
    due = Date.parse(local.replace(' ', 'T') + '+08:00');
    if (Number.isFinite(due) && !localTime(due).startsWith(local)) throw new Error('无效日期。');
  }
  if (!Number.isSafeInteger(due) || due <= now || due > 8640000000000000 - shanghai) throw new Error('请填写未来的北京时间或正整数秒数。');
  return { due, repeat: null };
}
