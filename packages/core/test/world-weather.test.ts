import { describe, expect, it } from "vitest";
import {
  type Climate,
  chillInWinter,
  climateIn,
  forecast,
  MAX_CLOCK_MINUTES,
  MAX_DAY,
  MAX_FORECAST_DAYS,
  DEFAULT_PACK as P,
  weatherOn,
} from "../src/index.ts";

const w = (c: Climate, day: number, place = "p1", region = "r1") => {
  const r = weatherOn(region, place, day, c, P);
  if (!r.ok) throw new Error(r.code);
  return r.weather;
};

describe("weatherOn", () => {
  it("is repeatable and differs by place and region", () => {
    expect(w("mild", 40)).toEqual(w("mild", 40));
    const kinds = (place: string, region = "r1") =>
      Array.from(
        { length: 60 },
        (_, d) => w("mild", d, place, region).kind,
      ).join();
    expect(kinds("a")).not.toBe(kinds("b"));
    expect(kinds("a")).not.toBe(kinds("a", "r2"));
  });
  it("respects each climate's table over a long run", () => {
    const count = (c: Climate) => {
      const m = new Map<string, number>();
      for (let d = 0; d < 4000; d++)
        m.set(w(c, d).kind, (m.get(w(c, d).kind) ?? 0) + 1);
      return m;
    };
    const hot = count("hot"),
      cold = count("cold"),
      mild = count("mild");
    expect(hot.has("snow")).toBe(false);
    expect(cold.has("heatwave")).toBe(false);
    expect(mild.has("snow") || mild.has("heatwave")).toBe(false);
    // within a few points of the table weights
    expect(Math.abs((mild.get("clear")! / 4000) * 100 - 50)).toBeLessThan(4);
    expect(Math.abs((cold.get("snow")! / 4000) * 100 - 40)).toBeLessThan(4);
    expect(Math.abs((hot.get("heatwave")! / 4000) * 100 - 30)).toBeLessThan(4);
  });
  it("ties effective climate and speed to the weather", () => {
    for (let d = 0; d < 500; d++) {
      for (const c of ["mild", "hot", "cold"] as const) {
        const x = w(c, d);
        expect(x.travelPercent).toBeGreaterThanOrEqual(50);
        expect(x.travelPercent).toBeLessThanOrEqual(100);
        if (x.kind === "heatwave") expect(x.effectiveClimate).toBe("hot");
        if (x.kind === "snow") expect(x.effectiveClimate).toBe("cold");
        if (x.kind === "clear") expect(x.effectiveClimate).toBe(c);
      }
    }
  });
  it("names bad input", () => {
    for (const d of [-1, 1.5, MAX_DAY + 1, NaN])
      expect(weatherOn("r", "p", d, "mild", P)).toEqual({
        ok: false,
        code: "BAD_DAY",
      });
    expect(weatherOn("r", "p", 1, "wet" as Climate, P)).toEqual({
      ok: false,
      code: "BAD_CLIMATE",
    });
    expect(weatherOn("r", "p", 1, "__proto__" as Climate, P)).toEqual({
      ok: false,
      code: "BAD_CLIMATE",
    });
    expect(weatherOn("", "p", 1, "mild", P)).toEqual({
      ok: false,
      code: "BAD_ID",
    });
    expect(weatherOn("r", "x".repeat(129), 1, "mild", P)).toEqual({
      ok: false,
      code: "BAD_ID",
    });
  });
});

describe("forecast", () => {
  it("equals the single days and is capped", () => {
    const f = forecast("r1", "p1", 10, 5, "cold", P);
    expect(f.ok && f.days).toEqual(
      [10, 11, 12, 13, 14].map((d) => w("cold", d)),
    );
    expect(forecast("r1", "p1", 0, MAX_FORECAST_DAYS + 1, "cold", P)).toEqual({
      ok: false,
      code: "TOO_MANY_DAYS",
    });
    expect(forecast("r1", "p1", 0, 0, "cold", P)).toEqual({
      ok: false,
      code: "TOO_MANY_DAYS",
    });
    expect(forecast("r1", "p1", MAX_DAY, 2, "cold", P)).toEqual({
      ok: false,
      code: "BAD_DAY",
    });
  });
});

describe("chillInWinter", () => {
  it("turns only mild into cold, only for winter", () => {
    expect(chillInWinter("mild", "winter", P)).toBe("cold");
    expect(chillInWinter("mild", "Spring", P)).toBe("mild");
    expect(chillInWinter("hot", "winter", P)).toBe("hot");
    expect(chillInWinter("cold", "winter", P)).toBe("cold");
  });
});

describe("climateIn", () => {
  it("chills only mild places, only in a season named winter", () => {
    expect(climateIn("plain", "Winter", P)).toBe("cold");
    expect(climateIn("plain", " winter ", P)).toBe("cold");
    expect(climateIn("plain", "Summer", P)).toBe("mild");
    expect(climateIn("plain", "", P)).toBe("mild");
    expect(climateIn("desert", "Winter", P)).toBe("hot");
    expect(climateIn("mountain", "Winter", P)).toBe("cold");
    expect(climateIn("mountain", "Summer", P)).toBe("cold");
    expect(climateIn("", "Winter", P)).toBe("cold");
  });
});

describe("weather at the largest clocks (M3 fix 5)", () => {
  it("covers every day the clock can reach, with 1-hour days, plus a full forecast", () => {
    // the shortest day a calendar allows is one hour
    const lastDay = Math.floor(MAX_CLOCK_MINUTES / 60);
    expect(MAX_DAY).toBeGreaterThanOrEqual(lastDay + MAX_FORECAST_DAYS - 1);
    for (const day of [600_000_060 / 60, lastDay - 1, lastDay])
      for (const c of ["mild", "hot", "cold"] as const)
        expect(weatherOn("r1", "p1", day, c, P).ok, `${day}`).toBe(true);
    const f = forecast("r1", "p1", lastDay, MAX_FORECAST_DAYS, "mild", P);
    expect(f.ok && f.days.length).toBe(MAX_FORECAST_DAYS);
  });
});
