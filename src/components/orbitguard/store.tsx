import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import { todayInZone } from "@/lib/orbitguard/time";
import type { Mode, PlanResult, PlannerInputs } from "@/lib/orbitguard/types";

const KEYS = {
  inputs: "orbitguard.inputs.v1",
  plan: "orbitguard.plan.v1",
  mode: "orbitguard.mode.v1",
} as const;

export const DEFAULT_INPUTS: PlannerInputs = {
  observatoryName: "",
  latitude: "",
  longitude: "",
  elevation: "",
  timezone: "Asia/Kolkata",
  date: "",
  startTime: "18:30",
  endTime: "22:30",
  endsNextDay: false,
  minAltitude: "30",
  dataSource: "celestrak",
  telescopeName: "",
  fovRadius: "0.5",
  bufferMin: "0",
  targets: [],
};

interface Store {
  /** False until browser storage has been read; storage-backed values are defaults before that. */
  hydrated: boolean;
  inputs: PlannerInputs;
  setInputs: (patch: Partial<PlannerInputs>) => void;
  plan: PlanResult | null;
  setPlan: (plan: PlanResult | null) => void;
  mode: Mode;
  setMode: (mode: Mode) => void;
}

const STORE_CTX_KEY = Symbol.for("orbitguard.store.context.v1");
type GlobalWithOrbitGuardCtx = typeof globalThis & {
  [STORE_CTX_KEY]?: ReturnType<typeof createContext<Store | null>>;
};
const globalStore = globalThis as GlobalWithOrbitGuardCtx;
// Keep one Context identity if Vite re-evaluates store.tsx with a ?t= query string.
const Ctx = (globalStore[STORE_CTX_KEY] ??= createContext<Store | null>(null));

function read<T>(key: string): T | null {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or blocked: the plan simply is not kept after a reload.
  }
}

export function OrbitGuardProvider({ children }: { children: ReactNode }) {
  const [hydrated, setHydrated] = useState(false);
  const [inputs, setInputsState] = useState<PlannerInputs>(DEFAULT_INPUTS);
  const [plan, setPlanState] = useState<PlanResult | null>(null);
  const [mode, setModeState] = useState<Mode>("live");

 
  useEffect(() => {
    try {
      const saved = read<Partial<PlannerInputs>>(KEYS.inputs);
      const merged = { ...DEFAULT_INPUTS, ...(saved ?? {}) };

      if (!merged.date) {
        try {
          merged.date = todayInZone(merged.timezone);
        } catch {
          merged.date = todayInZone(DEFAULT_INPUTS.timezone);
        }
      }

      setInputsState(merged);

      const savedPlan = read<PlanResult>(KEYS.plan);
      if (savedPlan && savedPlan.session && savedPlan.optimized) {
        setPlanState(savedPlan);
      }

      if (read<Mode>(KEYS.mode) === "demo") {
        setModeState("demo");
      }
    } finally {
      setHydrated(true);
    }
  }, []);


  const setInputs = useCallback((patch: Partial<PlannerInputs>) => {
    setInputsState((prev) => {
      const next = { ...prev, ...patch };
      write(KEYS.inputs, next);
      return next;
    });
  }, []);

  const setPlan = useCallback((next: PlanResult | null) => {
    setPlanState(next);
    write(KEYS.plan, next);
  }, []);

  const setMode = useCallback((next: Mode) => {
    setModeState(next);
    write(KEYS.mode, next);
  }, []);

  const value = useMemo(
    () => ({ hydrated, inputs, setInputs, plan, setPlan, mode, setMode }),
    [hydrated, inputs, setInputs, plan, setPlan, mode, setMode],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useOrbitGuard(): Store {
  const store = useContext(Ctx);
  if (!store) throw new Error("useOrbitGuard must be used inside OrbitGuardProvider");
  return store;
}
