import { afterEach, describe, expect, it, vi } from "vitest";
import { getGeminiModel } from "./agent";

describe("Gemini model configuration", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("uses the supported Flash-Lite model by default", () => {
    vi.stubEnv("GEMINI_MODEL", "");

    expect(getGeminiModel()).toBe("gemini-3.5-flash-lite");
  });

  it("preserves a non-empty model override", () => {
    vi.stubEnv("GEMINI_MODEL", "custom-model");

    expect(getGeminiModel()).toBe("custom-model");
  });
});
