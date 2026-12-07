'use client';

import { useEffect, useState } from 'react';
import { dayIn, longDate } from '@/lib/long-date';

/**
 * A release's date in the reader's own time zone. The page is built ahead of
 * time, so it starts with the UTC date and moves to the reader's day once
 * the browser knows their time zone.
 */
export function ReleaseDate({ date, time }: { date: string; time: string | null }) {
  const [day, setDay] = useState(date);
  useEffect(() => {
    if (time !== null) setDay(dayIn(time));
  }, [time]);
  return <time dateTime={time ?? date}>{longDate(day)}</time>;
}
