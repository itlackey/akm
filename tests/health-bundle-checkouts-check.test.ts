import { describe, expect, test } from "bun:test";
import { collectBundleCheckoutsCheck } from "../src/commands/health/bundle-checkouts-check";
import type { AkmConfig } from "../src/core/config/config";

// `bundle-checkouts` names a bundle whose git address akm cannot read, and still examines the others.

describe("bundle-checkouts check", () => {
  test("warns naming a bundle whose git address cannot be read, and goes on", async () => {
    const config: AkmConfig = {
      configVersion: "0.9.0",
      semanticSearchMode: "auto",
      bundles: { bad: { git: "owner/repo" }, worse: { git: "also/bad" } },
    };
    const result = await collectBundleCheckoutsCheck(() => config);
    expect(result.status).toBe("warn");
    expect(result.evidence).toEqual({
      findings: [
        "bad: its git address cannot be read (Invalid git URL: owner/repo)",
        "worse: its git address cannot be read (Invalid git URL: also/bad)",
      ],
    });
    expect(result.message).not.toContain("akm sync");
  });
});
