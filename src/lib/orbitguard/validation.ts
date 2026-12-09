import { isValidTimeZone, zonedToUtcMs } from "./time";
import type { PlannerInputs, Priority, ResolvedSession, Target } from "./types";

export type FieldErrors = Partial<Record<string, string>>;

const num = (v: string): number | null => {
  if (v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

export interface TargetDraft {
  name: string;
  ra: string;
  dec: string;
  durationMin: string;
  priority: Priority;
}

export function validateTargetDraft(d: TargetDraft): FieldErrors {
  const e: FieldErrors = {};
  if (!d.name.trim()) e["name"] = "Give the target a name.";
  else if (d.name.length > 80) e["name"] = "Keep the name under 80 characters.";
  const ra = num(d.ra);
  if (ra === null || ra < 0 || ra >= 360) e["ra"] = "Right Ascension must be from 0 to below 360°.";
  const dec = num(d.dec);
  if (dec === null || dec < -90 || dec > 90) e["dec"] = "Declination must be between -90° and +90°.";
  const dur = num(d.durationMin);
  if (dur === null || dur <= 0) e["durationMin"] = "Duration must be more than 0 minutes.";
  else if (dur > 720) e["durationMin"] = "Duration cannot be longer than 720 minutes.";
  return e;
}

export interface Resolution {
  errors: FieldErrors;
  session: ResolvedSession | null;
}

export const MAX_SESSION_HOURS = 14;

/** Validates the planner form and converts local session times to UTC. */
export function resolveInputs(i: PlannerInputs): Resolution {
  const e: FieldErrors = {};
  const lat = num(i.latitude);
  if (lat === null || lat < -90 || lat > 90) e["latitude"] = "Latitude must be between -90° and +90°.";
  const lon = num(i.longitude);
  if (lon === null || lon < -180 || lon > 180)
    e["longitude"] = "Longitude must be between -180° and +180°.";
  const elev = num(i.elevation);
  if (elev === null || elev < -500 || elev > 9000)
    e["elevation"] = "Elevation must be a number of metres between -500 and 9000.";
  if (!isValidTimeZone(i.timezone))
    e["timezone"] = "Enter a valid IANA timezone, for example Asia/Kolkata.";
  const minAlt = num(i.minAltitude);
  if (minAlt === null || minAlt < 0 || minAlt >= 90)
    e["minAltitude"] = "Minimum altitude must be from 0° to below 90°.";
  const fov = num(i.fovRadius);
  if (fov === null || fov <= 0 || fov > 10)
    e["fovRadius"] = "Field-of-view radius must be more than 0° and at most 10°.";
  const buffer = i.bufferMin.trim() === "" ? 0 : num(i.bufferMin);
  if (buffer === null || buffer < 0 || buffer > 60)
    e["bufferMin"] = "Safety buffer must be between 0 and 60 minutes.";

  let startMs: number | null = null;
  let endMs: number | null = null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(i.date)) e["date"] = "Choose an observation date.";
  if (!/^\d{2}:\d{2}$/.test(i.startTime)) e["startTime"] = "Choose a start time.";
  if (!/^\d{2}:\d{2}$/.test(i.endTime)) e["endTime"] = "Choose an end time.";
  if (!e["date"] && !e["startTime"] && !e["endTime"] && !e["timezone"]) {
    startMs = zonedToUtcMs(i.date, i.startTime, i.timezone);
    endMs = zonedToUtcMs(i.date, i.endTime, i.timezone);
    if (startMs === null || endMs === null) {
      e["date"] = "This date and time could not be read.";
    } else {
      if (i.endsNextDay) endMs += 86_400_000;
      if (endMs <= startMs) {
        e["endTime"] =
          "The end time is not after the start time. If the session runs past midnight, switch on “Ends the next day”.";
      } else if (endMs - startMs > MAX_SESSION_HOURS * 3_600_000) {
        e["endTime"] = `A session can be at most ${MAX_SESSION_HOURS} hours long.`;
      }
    }
  }

  if (i.targets.length === 0) {
    e["targets"] = "Add at least one target to the observation queue.";
  } else if (startMs !== null && endMs !== null && !e["endTime"]) {
    const sessionMin = (endMs - startMs) / 60_000;
    const tooLong = i.targets.filter((t: Target) => t.durationMin > sessionMin);
    if (tooLong.length > 0) {
      e["targets"] =
        `${tooLong.map((t) => t.name).join(", ")} need${tooLong.length === 1 ? "s" : ""} longer than the ${Math.round(sessionMin)}-minute session. Shorten the observation or lengthen the session.`;
    }
  }

  if (
    Object.keys(e).length > 0 ||
    lat === null ||
    lon === null ||
    elev === null ||
    minAlt === null ||
    fov === null ||
    buffer === null ||
    startMs === null ||
    endMs === null
  ) {
    return { errors: e, session: null };
  }
  return {
    errors: e,
    session: {
      observatoryName: i.observatoryName.trim(),
      telescopeName: i.telescopeName.trim(),
      latitude: lat,
      longitude: lon,
      elevation: elev,
      timezone: i.timezone.trim(),
      date: i.date,
      sessionStartMs: startMs,
      sessionEndMs: endMs,
      minAltitude: minAlt,
      fovRadius: fov,
      bufferMin: buffer,
      dataSource: i.dataSource,
    },
  };
}
