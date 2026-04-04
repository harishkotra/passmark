import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock instrumentation
vi.mock("../../instrumentation", () => ({ axiomEnabled: false }));

// Mock Redis
vi.mock("../../redis", () => ({
  redis: {
    hgetall: vi.fn().mockResolvedValue({}),
    hset: vi.fn().mockResolvedValue("OK"),
    expire: vi.fn().mockResolvedValue(1),
  },
}));

// Mock axiom/ai
vi.mock("axiom/ai", () => ({
  withSpan: vi.fn((_meta: unknown, fn: () => unknown) => fn()),
  wrapAISDKModel: vi.fn((model: unknown) => model),
  wrapTool: vi.fn((_name: unknown, tool: unknown) => tool),
  initAxiomAI: vi.fn(),
  RedactionPolicy: { AxiomDefault: {} },
}));

// Mock AI SDK but let it call the provided tools via opts.tools when invoked
vi.mock("ai", async (importOriginal) => {
  const actual = await importOriginal<typeof import("ai")>();
  return {
    ...actual,
    generateText: vi.fn().mockImplementation(async (opts: any) => {
      // If the agent supplies tools, invoke the coordinate click tool to simulate an agent action
      try {
        if (opts && opts.tools && typeof opts.tools.browser_click_coordinate?.execute === "function") {
          await opts.tools.browser_click_coordinate.execute({
            x: 42,
            y: 99,
            button: "left",
            reasoning: "Click at coordinate",
            doesActionAdvanceUsTowardsGoal: true,
          });
        }
      } catch (e) {
        // ignore; clickAt will handle fallbacks
      }

      // Notify onStepFinish if provided (used for reasoning callbacks)
      if (typeof opts?.onStepFinish === "function") {
        await opts.onStepFinish({
          toolCalls: [
            {
              toolName: "browser_click_coordinate",
              input: { reasoning: "Click at coordinate" },
            },
          ],
        });
      }

      // Return a single tool call so runSteps will attempt to cache it
      return {
        text: "done",
        steps: [
          {
            toolCalls: [
              { toolName: "browser_click_coordinate", input: { reasoning: "Click at coordinate" } },
            ],
          },
        ],
      };
    }),
    generateObject: vi.fn().mockResolvedValue({ object: {} }),
    streamText: vi.fn(),
  };
});

// Mock models to avoid real API keys resolution
vi.mock("../../models", () => ({ resolveModel: vi.fn().mockReturnValue("mocked-model") }));

// Use real tools (do NOT mock ../../tools)

// Mock utils used by runSteps + tools
vi.mock("../../utils", () => ({
  runLocatorCode: vi.fn().mockResolvedValue(undefined),
  safeSnapshot: vi.fn().mockResolvedValue("snapshot content"),
  verifyActionEffect: vi.fn().mockResolvedValue(undefined),
  waitForCondition: vi.fn().mockResolvedValue(undefined),
  waitForDOMStabilization: vi.fn().mockResolvedValue(undefined),
  generatePhoneNumber: vi.fn().mockReturnValue("1234567890"),
}));

// Mock extract + assertion + logger + email + secure runner
vi.mock("../../extract", () => ({ extractDataWithAI: vi.fn().mockResolvedValue("extracted-value") }));
vi.mock("../../assertion", () => ({ assert: vi.fn().mockResolvedValue("assertion passed") }));
vi.mock("../../logger", () => ({ logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("../../email", () => ({ extractEmailContent: vi.fn(), generateEmail: vi.fn().mockReturnValue("test@example.com") }));
vi.mock("../../utils/secure-script-runner", () => ({ runSecureScript: vi.fn().mockResolvedValue(undefined) }));

import { runSteps } from "../../index";
import { resetConfig, configure } from "../../config";
import { redis } from "../../redis";
import type { Page } from "@playwright/test";

function createMockPage() {
  const mockLocator = {
    click: vi.fn().mockResolvedValue(undefined),
    describe: vi.fn().mockReturnThis(),
  } as any;

  return {
    locator: vi.fn().mockReturnValue(mockLocator),
    ariaSnapshot: vi.fn().mockResolvedValue("snapshot content"),
    screenshot: vi.fn().mockResolvedValue(Buffer.from("fake-screenshot")),
    url: vi.fn().mockReturnValue("https://example.com"),
    // emulate elementFromPoint -> aria-ref resolver
    evaluate: vi.fn().mockResolvedValue("my-aria-ref"),
    mouse: {
      // Simulate coordinate click failing so fallback triggers
      click: vi.fn().mockRejectedValue(new Error("mouse failure")),
    },
    waitForLoadState: vi.fn().mockResolvedValue(undefined),
  } as unknown as Page;
}

describe("runSteps CUA integration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetConfig();
    // Ensure redis starts empty
    vi.mocked(redis!.hgetall).mockResolvedValue({});

    // Enable CUA and configure a model list
    configure({ ai: { cua: { enabled: true, models: ["mock-cua-model"] } } });
  });

  it("uses coordinate tool and falls back to aria-ref locator, then caches locator", async () => {
    const page = createMockPage();
    const steps = [{ description: "Click by coordinate" }];

    await runSteps({ page, userFlow: "cua flow", steps });

    // Coordinate click attempted (and failed)
    expect(page.mouse.click).toHaveBeenCalled();

    // Fallback looked up aria-ref and clicked via locator
    expect(page.locator).toHaveBeenCalledWith("aria-ref=my-aria-ref");

    // Redis should have cached the resolved action with locator
    expect(redis!.hset).toHaveBeenCalled();
    const [key, cacheData] = vi.mocked(redis!.hset).mock.calls[0];
    expect(String(key)).toContain("cua flow");
    expect(cacheData).toBeDefined();
    expect((cacheData as any).locator).toBe("aria-ref=my-aria-ref");
  });
});
