/**
 * Counts failed sign-ins per hour and says so in the log (D-191). The limits count per visitor,
 * so many addresses guessing at one account are not slowed as a group: this line is how that shows.
 * No address and no account is written. It never throws: a sign-in must not fail because of the count.
 */
type Counter = { incr(key: string): Promise<number>; expire(key: string, seconds: number): Promise<unknown> };

export const noteFailedSignIn = async (counter: Counter, log: (line: string) => void = console.log, now = new Date()): Promise<number> => {
  try {
    const hour = now.toISOString().slice(0, 13);
    const key = `postonce:failed-sign-ins:${hour}`;
    const count = await counter.incr(key);
    if (count === 1) await counter.expire(key, 7200);
    // the first of the hour, then every tenth, so an attack does not flood the log
    if (count === 1 || count % 10 === 0) log(`PostOnce sign-in: ${count} failed sign-ins in the hour from ${hour}:00 UTC`);
    return count;
  } catch {
    return 0;
  }
};
