import { useEffect, useState } from 'react';
import api from '../config/api';

/**
 * The licences a release in `category` rests on, read when the release is about to be confirmed.
 * [1.184.0] The department's signatories and the releasing account's own, each only when it is due
 * (90 or 30 days ahead, or expired). Warns only: nothing waits on it, and a failed read is said as
 * such rather than as "nothing due".
 *
 * @returns {{ warnings: Array<{id:number, warning:string, state:string, isReleaser?:boolean}>, failed: boolean }}
 */
export function useLicenceWarnings(category, active) {
  const [state, setState] = useState({ warnings: [], failed: false });

  useEffect(() => {
    if (!active || !category) return undefined;
    let live = true;
    api.get(`/results/licence-check/${encodeURIComponent(category)}`)
      .then((res) => { if (live) setState({ warnings: res.data.data.warnings || [], failed: false }); })
      .catch(() => { if (live) setState({ warnings: [], failed: true }); });
    return () => { live = false; };
  }, [category, active]);

  return active ? state : { warnings: [], failed: false };
}
