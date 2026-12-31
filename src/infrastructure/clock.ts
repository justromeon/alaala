import type { Clock } from "../application/ports";
import { utcTimestampFromEpochMs, type UtcTimestamp } from "../shared/time";

export const systemClock: Clock = {
  now(): UtcTimestamp {
    const timestamp = utcTimestampFromEpochMs(Date.now());
    if (!timestamp.ok) {
      throw new Error(`System clock produced an invalid timestamp: ${timestamp.error}`);
    }
    return timestamp.value;
  },
};
