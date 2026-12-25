// Opening hours are enforced by default, so tests that place orders need a server whose clock is
// inside 10:00-23:00 IST (when 108 of the 120 restaurants are open). This checks the running server.

export async function serverHoursProblem(base: string): Promise<string | null> {
  const h = await fetch(`${base}/api/health`).then((r) => r.json()).catch(() => null);
  const oh = h?.open_hours as { enforced: boolean; time_ist: string; pinned: boolean } | undefined;
  if (!oh || !oh.enforced) return null;
  const [hh, mm] = oh.time_ist.split(":").map(Number);
  const mins = hh * 60 + mm;
  if (mins >= 10 * 60 && mins < 23 * 60) return null;
  return (
    `The server's clock is ${oh.time_ist} IST, when most restaurants are closed (opening hours are enforced).\n` +
    `Restart the app with a pinned test clock, then run the tests again:\n` +
    `  OPEN_HOURS_TEST_TIME=13:00 npm run dev`
  );
}
