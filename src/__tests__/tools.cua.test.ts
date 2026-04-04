import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock instrumentation
vi.mock("../instrumentation", () => ({ axiomEnabled: false }));

// Mock axiom/ai
vi.mock("axiom/ai", () => ({
  withSpan: vi.fn((_meta: unknown, fn: () => unknown) => fn()),
  wrapAISDKModel: vi.fn((model: unknown) => model),
  wrapTool: vi.fn((_name: unknown, tool: unknown) => tool),
  initAxiomAI: vi.fn(),
  RedactionPolicy: { AxiomDefault: {} },
}));

// Mock utils that PlaywrightTools depends on
vi.mock("../utils", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../utils")>();
  return {
    ...actual,
    verifyActionEffect: vi.fn().mockResolvedValue({ success: true }),
    waitForDOMStabilization: vi.fn().mockResolvedValue(undefined),
  };
});

import { getAItools } from "../tools";
import { redis } from "../redis";

function createMockPage() {
  const mockLocator = {
    click: vi.fn().mockResolvedValue(undefined),
    fill: vi.fn().mockResolvedValue(undefined),
    describe: vi.fn().mockReturnThis(),
  } as any;

  return {
    locator: vi.fn().mockReturnValue(mockLocator),
    ariaSnapshot: vi.fn().mockResolvedValue("snapshot content"),
    screenshot: vi.fn().mockResolvedValue(Buffer.from("fake-screenshot")),
    url: vi.fn().mockReturnValue("https://example.com"),
    evaluate: vi.fn().mockResolvedValue(null),
    mouse: {
      click: vi.fn().mockResolvedValue(undefined),
    },
    waitForLoadState: vi.fn().mockResolvedValue(undefined),
  } as any;
}

describe("CUA coordinate tools", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Reset redis mock if present
    if (redis && (redis as any).hgetall) vi.mocked((redis as any).hgetall).mockResolvedValue({});
  });

  it("returns confidence and metadata on successful coordinate click", async () => {
    const page = createMockPage();

    const { tools, getPendingCacheData } = getAItools(page as any, { cua: true });

    const res: any = await (tools as any).browser_click_coordinate.execute({
      x: 10,
      y: 20,
      button: "left",
      reasoning: "test",
      doesActionAdvanceUsTowardsGoal: true,
    });

    expect(res.success).toBe(true);
    expect(res.confidence).toBeGreaterThan(0.5);
    expect(res.metadata).toBeDefined();
    expect(res.metadata.method).toBe("coordinate");

    const pending = getPendingCacheData();
    expect(pending).toBeDefined();
    expect(pending.action).toBe("click");
  });

  it("falls back to aria-ref locator when coordinate click fails", async () => {
    const page = createMockPage();

    // Make mouse.click fail
    vi.mocked(page.mouse.click).mockRejectedValue(new Error("mouse failure"));

    // Return an aria-ref from elementFromPoint lookup
    vi.mocked(page.evaluate).mockImplementation(async (fn: any, arg: any) => {
      // When called to find aria-ref, return 'my-ref'
      if (typeof fn === "function") {
        // emulate returning an aria-ref when searching DOM
        return "my-aria-ref";
      }
      return null;
    });

    const mockLocator = { click: vi.fn().mockResolvedValue(undefined) } as any;
    vi.mocked(page.locator).mockReturnValue(mockLocator);

    const { tools, getPendingCacheData } = getAItools(page as any, { cua: true });

    const res: any = await (tools as any).browser_click_coordinate.execute({
      x: 30,
      y: 40,
      button: "left",
      reasoning: "test",
      doesActionAdvanceUsTowardsGoal: true,
    });

    expect(res.success).toBe(true);
    expect(res.metadata.fallback).toBe("aria-ref");
    expect(page.locator).toHaveBeenCalledWith("aria-ref=my-aria-ref");

    const pending = getPendingCacheData();
    expect(pending).toBeDefined();
    expect(pending.locator).toBe("aria-ref=my-aria-ref");
  });
});
