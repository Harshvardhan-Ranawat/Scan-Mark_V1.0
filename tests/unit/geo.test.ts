import { describe, expect, it } from "vitest";
import { parseCoordinates } from "@/lib/geo";

describe("parseCoordinates (Google Maps formats)", () => {
  it("reads degrees-minutes-seconds", () => {
    expect(parseCoordinates(`15°24'49.2"N 74°00'42.6"E`)).toEqual({
      lat: 15.413667,
      lng: 74.011833,
    });
    expect(parseCoordinates(`15°24′49.2″N, 74°00′42.6″E`)).toEqual({
      lat: 15.413667,
      lng: 74.011833,
    });
    expect(parseCoordinates(`74°00'42.6"E 15°24'49.2"N`)).toEqual({
      lat: 15.413667,
      lng: 74.011833,
    });
    expect(parseCoordinates(`33°51'54.5"S 151°12'35.6"E`)).toEqual({
      lat: -33.865139,
      lng: 151.209889,
    });
  });
  it("reads decimal pairs", () => {
    expect(parseCoordinates("15.413667, 74.011833")).toEqual({ lat: 15.413667, lng: 74.011833 });
    expect(parseCoordinates("23.2156 72.6369")).toEqual({ lat: 23.2156, lng: 72.6369 });
  });
  it("rejects nonsense and out-of-range values", () => {
    expect(parseCoordinates("Lab 3")).toBeNull();
    expect(parseCoordinates("95.0, 74.0")).toBeNull();
    expect(parseCoordinates(`15°24'49.2"N 16°00'00"S`)).toBeNull();
  });
});
