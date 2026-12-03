import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  forceAllFeaturesOn,
  setFeatureOn,
  shouldRegisterHarness,
} from "../../../features/switches/model/featureSwitches";

describe("registerBuiltinHarnesses feature gates", () => {
  afterEach(() => {
    forceAllFeaturesOn(true);
  });

  it("skips providers whose switch is off", () => {
    forceAllFeaturesOn(false);
    setFeatureOn("provider.pi", false);
    expect(shouldRegisterHarness("pi")).toBe(false);
    expect(shouldRegisterHarness("claude")).toBe(true);
  });

  beforeEach(() => {
    forceAllFeaturesOn(true);
  });
});