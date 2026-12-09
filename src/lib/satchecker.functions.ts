import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { fetchFovTask, pingSatChecker, submitFovTask } from "./satchecker.server";

// Server-side proxy for the IAU CPS SatChecker API: the browser never calls it directly.

const fovSchema = z.object({
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  elevation: z.number().min(-500).max(9000),
  startTimeJd: z.number().min(2_400_000).max(2_500_000),
  durationSec: z.number().int().min(60).max(3600),
  ra: z.number().min(0).max(360),
  dec: z.number().min(-90).max(90),
  fovRadius: z.number().gt(0).max(10),
  dataSource: z.enum(["any", "celestrak", "spacetrack"]),
});

export const submitSatelliteTask = createServerFn({ method: "POST" })
  .inputValidator((d) => fovSchema.parse(d))
  .handler(async ({ data }) => submitFovTask(data));

const statusSchema = z.object({
  taskId: z.string().regex(/^[0-9a-fA-F-]{8,64}$/),
  fovRadius: z.number().gt(0).max(10),
});

export const getSatelliteTask = createServerFn({ method: "POST" })
  .inputValidator((d) => statusSchema.parse(d))
  .handler(async ({ data }) => fetchFovTask(data.taskId, data.fovRadius));

export const checkSatChecker = createServerFn({ method: "GET" }).handler(async () =>
  pingSatChecker(),
);
