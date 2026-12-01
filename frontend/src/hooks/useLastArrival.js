import { useEffect, useState } from 'react';
import api from '../config/api';
import { minuteOf } from '../lib/arrivalWindows';

/**
 * [1.202.0] The last patient the clinic accepts ("before 3:30pm"), as a minute of the day, from the public
 * schedule; null until read, or when the read fails (then nothing is said, never a wrong time).
 */
export function useLastArrival() {
  const [minute, setMinute] = useState(null);
  useEffect(() => {
    let live = true;
    api.get('/schedule/public')
      .then((res) => { if (live) setMinute(minuteOf(res.data.data?.lastArrivalTime)); })
      .catch(() => {});
    return () => { live = false; };
  }, []);
  return Number.isFinite(minute) ? minute : null;
}

/** True once the clock has passed the last arrival time. */
export const pastLastArrival = (lastArrival, now = new Date()) => (
  lastArrival !== null && now.getHours() * 60 + now.getMinutes() >= lastArrival
);
