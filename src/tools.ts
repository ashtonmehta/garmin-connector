// The MCP tools. Every tool is read-only and calls one Garmin Personal API endpoint.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { GarminClient, GarminError, type Query } from './garmin.js';

const MAX_CHARS = 90_000;

const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
  .describe('Calendar date, YYYY-MM-DD');

const includeSamples = z
  .boolean()
  .optional()
  .describe('Include the minute-by-minute samples (large). Default false: summaries only.');

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

function checkRange(start: string, end: string, maxDays: number): void {
  const a = Date.parse(`${start}T00:00:00Z`);
  const b = Date.parse(`${end}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) throw new GarminError('Dates must be real calendar dates in YYYY-MM-DD.');
  if (b < a) throw new GarminError('endDate must be on or after startDate.');
  const days = Math.round((b - a) / 86_400_000) + 1;
  if (days > maxDays) throw new GarminError(`Garmin allows at most ${maxDays} days per request here; split the range.`);
}

/** Drop nulls and empty values; unless asked, replace long time-series arrays with a count. */
function compact(value: unknown, keepSamples: boolean, depth = 0): unknown {
  if (value === null || value === undefined) return undefined;
  if (Array.isArray(value)) {
    const looksLikeSeries = value.length > 50 && value.every((v) => typeof v === 'number' || Array.isArray(v) || v === null);
    if (looksLikeSeries && !keepSamples && depth > 0) return `[${value.length} samples omitted; ask with includeSamples=true]`;
    const items = value.map((v) => compact(v, keepSamples, depth + 1)).filter((v) => v !== undefined);
    return items.length ? items : undefined;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const c = compact(v, keepSamples, depth + 1);
      if (c !== undefined) out[k] = c;
    }
    return Object.keys(out).length ? out : undefined;
  }
  return value;
}

function asText(data: unknown, keepSamples = false) {
  let text = JSON.stringify(compact(data, keepSamples) ?? null);
  if (text.length > MAX_CHARS) {
    text = `${text.slice(0, MAX_CHARS)}\n…[cut at ${MAX_CHARS} characters; ask for a shorter date range]`;
  }
  return { content: [{ type: 'text' as const, text }] };
}

function asError(err: unknown) {
  const message = err instanceof GarminError ? err.message : 'Unexpected error reading Garmin data.';
  if (!(err instanceof GarminError)) console.error('tool error', err);
  return { isError: true, content: [{ type: 'text' as const, text: message }] };
}

export function registerTools(server: McpServer, garmin: GarminClient): void {
  const run =
    <A>(fn: (args: A) => Promise<{ data: unknown; keep?: boolean }>) =>
    async (args: A) => {
      try {
        const { data, keep } = await fn(args);
        return asText(data, keep);
      } catch (err) {
        return asError(err);
      }
    };
  const get = (path: string, query?: Query) => garmin.get(path, query);

  server.registerTool(
    'garmin_daily_summaries',
    {
      title: 'Daily summaries',
      description:
        'One row per day: resting heart rate, min/max heart rate, steps, calories, intensity minutes, stress averages, Body Battery high/low and more. Best tool for recovery and baseline trends. Up to 92 days per call.',
      inputSchema: { startDate: date, endDate: date },
      annotations: READ_ONLY,
    },
    run(async ({ startDate, endDate }: { startDate: string; endDate: string }) => {
      checkRange(startDate, endDate, 92);
      return { data: await get('/usersummary-service/v2/dailysummaries', { startDate, endDate }) };
    }),
  );

  server.registerTool(
    'garmin_sleep',
    {
      title: 'Sleep for one night',
      description:
        'Sleep for the night that ends on the given date: duration, deep/light/REM/awake time, sleep score, average overnight HRV, respiration and SpO2 where the watch records them.',
      inputSchema: { date, includeSamples },
      annotations: READ_ONLY,
    },
    run(async ({ date: d, includeSamples: s }: { date: string; includeSamples?: boolean }) => ({
      data: await get('/sleep-service/sleep/dailySleep', { date: d }),
      keep: s,
    })),
  );

  server.registerTool(
    'garmin_sleep_history',
    {
      title: 'Sleep history',
      description: 'Nightly sleep summaries (duration, stages, sleep score) for a date range. Up to 31 days per call.',
      inputSchema: { startDate: date, endDate: date },
      annotations: READ_ONLY,
    },
    run(async ({ startDate, endDate }: { startDate: string; endDate: string }) => {
      checkRange(startDate, endDate, 31);
      return { data: await get('/sleep-service/sleep/dailySleepSummariesByDate', { startDate, endDate }) };
    }),
  );

  server.registerTool(
    'garmin_hrv',
    {
      title: 'HRV for one night',
      description:
        'Heart rate variability for one night: nightly average, 7-day average, baseline range and HRV status (balanced, unbalanced, low).',
      inputSchema: { date, includeSamples },
      annotations: READ_ONLY,
    },
    run(async ({ date: d, includeSamples: s }: { date: string; includeSamples?: boolean }) => ({
      data: await get(`/hrv-service/hrv/${d}`),
      keep: s,
    })),
  );

  server.registerTool(
    'garmin_hrv_history',
    {
      title: 'HRV history',
      description: 'Daily HRV summaries (nightly average, weekly average, status, baseline) for a date range. Up to 31 days per call.',
      inputSchema: { startDate: date, endDate: date },
      annotations: READ_ONLY,
    },
    run(async ({ startDate, endDate }: { startDate: string; endDate: string }) => {
      checkRange(startDate, endDate, 31);
      return { data: await get(`/hrv-service/hrv/daily/${startDate}/${endDate}`) };
    }),
  );

  server.registerTool(
    'garmin_heart_rate',
    {
      title: 'Heart rate for one day',
      description: 'Resting, minimum and maximum heart rate for a day, and the 7-day resting average.',
      inputSchema: { date, includeSamples },
      annotations: READ_ONLY,
    },
    run(async ({ date: d, includeSamples: s }: { date: string; includeSamples?: boolean }) => ({
      data: await get('/wellness-service/wellness/dailyHeartRate', { date: d }),
      keep: s,
    })),
  );

  server.registerTool(
    'garmin_body_battery',
    {
      title: 'Body Battery',
      description: 'Daily Body Battery: charged, drained, highest and lowest values. Up to 31 days per call.',
      inputSchema: { startDate: date, endDate: date, includeSamples },
      annotations: READ_ONLY,
    },
    run(async ({ startDate, endDate, includeSamples: s }: { startDate: string; endDate: string; includeSamples?: boolean }) => {
      checkRange(startDate, endDate, 31);
      return { data: await get('/wellness-service/wellness/bodyBattery/reports/daily', { startDate, endDate }), keep: s };
    }),
  );

  server.registerTool(
    'garmin_stress',
    {
      title: 'Stress',
      description: 'Daily all-day stress levels for a date range. Up to 28 days per call.',
      inputSchema: { startDate: date, endDate: date },
      annotations: READ_ONLY,
    },
    run(async ({ startDate, endDate }: { startDate: string; endDate: string }) => {
      checkRange(startDate, endDate, 28);
      return { data: await get(`/usersummary-service/stats/stress/daily/${startDate}/${endDate}`) };
    }),
  );

  server.registerTool(
    'garmin_activities',
    {
      title: 'Find activities',
      description:
        'List workouts newest first, with distance, duration, pace or speed, heart rate, power, training effect and more. Filter by date and type (for example running, cycling, lap_swimming, open_water_swimming, strength_training).',
      inputSchema: {
        startDate: date.optional(),
        endDate: date.optional(),
        activityType: z.string().regex(/^[a-z_]{2,40}$/).optional().describe('Garmin activity type key, e.g. running'),
        limit: z.number().int().min(1).max(100).optional().describe('How many to return, 1 to 100. Default 20.'),
        start: z.number().int().min(0).optional().describe('Offset for paging. Default 0.'),
      },
      annotations: READ_ONLY,
    },
    run(
      async (a: { startDate?: string; endDate?: string; activityType?: string; limit?: number; start?: number }) => ({
        data: await get('/activitylist-service/activities/search/activities', {
          startDate: a.startDate,
          endDate: a.endDate,
          activityType: a.activityType,
          limit: a.limit ?? 20,
          start: a.start ?? 0,
        }),
      }),
    ),
  );

  server.registerTool(
    'garmin_activity',
    {
      title: 'One activity in detail',
      description: 'Full summary of one activity by its Garmin activity ID (from garmin_activities): splits, zones, effects and device metrics.',
      inputSchema: { activityId: z.string().regex(/^\d{1,20}$/).describe('Garmin activity ID'), includeSamples },
      annotations: READ_ONLY,
    },
    run(async ({ activityId, includeSamples: s }: { activityId: string; includeSamples?: boolean }) => ({
      data: await get(`/activity-service/activity/${activityId}`),
      keep: s,
    })),
  );

  server.registerTool(
    'garmin_heart_rate_zones',
    {
      title: 'Heart rate zones',
      description: 'Your heart rate zone settings in Garmin Connect, per sport.',
      inputSchema: {},
      annotations: READ_ONLY,
    },
    run(async () => ({ data: await get('/biometric-service/heartRateZones/v2') })),
  );

  server.registerTool(
    'garmin_fitness_age',
    {
      title: 'Fitness age',
      description: 'Fitness age and the factors behind it on a given date.',
      inputSchema: { date },
      annotations: READ_ONLY,
    },
    run(async ({ date: d }: { date: string }) => ({ data: await get(`/fitnessage-service/fitnessage/v2/${d}`) })),
  );
}
