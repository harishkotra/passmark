import { tool } from "ai";
import { z } from "zod";
import { Locator, type Page } from "@playwright/test";
import { wrapTool } from "axiom/ai";
import shortid from "shortid";
import { getConfig } from "./config";
import { axiomEnabled } from "./instrumentation";
import { logger } from "./logger";
import { LOCATOR_ACTION_TIMEOUT, SNAPSHOT_TIMEOUT, STOP_DELAY } from "./constants";
import { verifyActionEffect } from "./utils";
import {
  PlaywrightTestArgs,
  PlaywrightTestOptions,
  PlaywrightWorkerArgs,
  PlaywrightWorkerOptions,
  TestType,
} from "@playwright/test";

type ToolSettings = {
  abortController?: AbortController;
  currentStep?: { description: string; data?: Record<string, string> };
  test?: TestType<
    PlaywrightTestArgs & PlaywrightTestOptions,
    PlaywrightWorkerArgs & PlaywrightWorkerOptions
  >;
  /** When true, include CUA (coordinate-based) tools suitable for advanced models */
  cua?: boolean;
};

// Only wrap tools with Axiom instrumentation when Axiom is configured
const maybeWrapTool: typeof wrapTool = axiomEnabled ? wrapTool : <T>(_name: string, t: T): T => t;

export function getAItools(page: Page, settings?: ToolSettings) {
  const playwrightTools = new PlaywrightTools(page, settings);

  const withSnapshot = async <TArgs, TResult>(
    fn: (args: TArgs) => Promise<TResult>,
    args: TArgs,
  ) => {
    try {
      const result = await fn(args);

      const snapshot = await playwrightTools.getSnapshot();
      return { ...result, snapshot };
    } catch (_error) {
      return `Error executing this action. Retry the action or try a different one.\n\nLatest Snapshot:\n\n${await playwrightTools.getSnapshot()}`;
    }
  };

  const tools = {
    browser_navigate: maybeWrapTool(
      "browser_navigate",
      tool({
        description:
          "Navigate to a URL. This tool should be used only when an explicit instruction to navigate is given",
        inputSchema: playwrightTools.navigateSchema,
        execute: async (args) => withSnapshot(playwrightTools.navigate.bind(playwrightTools), args),
      }),
    ),
    browser_click: maybeWrapTool(
      "browser_click",
      tool({
        description: "Click on an element",
        inputSchema: playwrightTools.clickSchema,
        execute: async (args) => withSnapshot(playwrightTools.click.bind(playwrightTools), args),
      }),
    ),
    browser_type: maybeWrapTool(
      "browser_type",
      tool({
        description: "Type text into an element",
        inputSchema: playwrightTools.typeSchema,
        execute: async (args) => withSnapshot(playwrightTools.type.bind(playwrightTools), args),
      }),
    ),
    browser_take_screenshot: maybeWrapTool(
      "browser_take_screenshot",
      tool({
        description: "Take a screenshot",
        // @ts-expect-error schema type mismatch with tool() generic
        inputSchema: playwrightTools.screenshotSchema,
        // @ts-expect-error args type inferred from inputSchema
        execute: async (args) => {
          const fn = playwrightTools.takeScreenshot.bind(playwrightTools);
          const screenshot = await fn(args);
          return screenshot;
        },
        // @ts-expect-error custom toModelOutput for media content
        toModelOutput: (result) => {
          return {
            type: "content",
            value: [{ type: "media", data: result, mediaType: "image/png" }],
          };
        },
      }),
    ),
    browser_press_key: maybeWrapTool(
      "browser_press_key",
      tool({
        description: "Press a key",
        inputSchema: playwrightTools.pressKeySchema,
        execute: async (args) => withSnapshot(playwrightTools.pressKey.bind(playwrightTools), args),
      }),
    ),
    browser_navigate_back: maybeWrapTool(
      "browser_navigate_back",
      tool({
        description: "Go back to previous page",
        inputSchema: z.object({}),
        execute: async () => withSnapshot(playwrightTools.goBack.bind(playwrightTools), {}),
      }),
    ),
    browser_navigate_forward: maybeWrapTool(
      "browser_navigate_forward",
      tool({
        description: "Go forward to next page",
        inputSchema: z.object({}),
        execute: async () => withSnapshot(playwrightTools.goForward.bind(playwrightTools), {}),
      }),
    ),
    browser_reload: maybeWrapTool(
      "browser_reload",
      tool({
        description: "Reload the current page",
        inputSchema: z.object({
          reasoning: z.string().describe("A quick one-line reasoning behind this action"),
        }),
        execute: async (args) => withSnapshot(playwrightTools.reload.bind(playwrightTools), args),
      }),
    ),
    browser_snapshot: maybeWrapTool(
      "browser_snapshot",
      tool({
        description: "Take fresh snapshot of the current page",
        inputSchema: z.object({
          reasoning: z.string().describe("A quick one-line reasoning behind this action"),
        }),
        execute: async (_args) => {
          return await playwrightTools.getSnapshot();
        },
      }),
    ),
    browser_wait: maybeWrapTool(
      "browser_wait",
      tool({
        description: "Wait for a specified amount of time",
        inputSchema: playwrightTools.waitSchema,
        execute: async (args) => withSnapshot(playwrightTools.wait.bind(playwrightTools), args),
      }),
    ),
    browser_mouse_move: maybeWrapTool(
      "browser_mouse_move",
      tool({
        description: "Move the mouse to a specific coordinate",
        inputSchema: playwrightTools.mouseMoveSchema,
        execute: async (args) =>
          withSnapshot(playwrightTools.mouseMove.bind(playwrightTools), args),
      }),
    ),
    // Coordinate-based convenience click for CUA-capable models
    browser_click_coordinate: maybeWrapTool(
      "browser_click_coordinate",
      tool({
        description: "Click on a specific (x,y) coordinate on the page",
        inputSchema: playwrightTools.clickAtSchema,
        execute: async (args) => withSnapshot(playwrightTools.clickAt.bind(playwrightTools), args as any),
      }),
    ),
    browser_mouse_down: maybeWrapTool(
      "browser_mouse_down",
      tool({
        description: "Press the left mouse button.",
        inputSchema: playwrightTools.mouseDownSchema,
        execute: async (args) =>
          withSnapshot(playwrightTools.mouseDown.bind(playwrightTools), args),
      }),
    ),
    browser_mouse_up: maybeWrapTool(
      "browser_mouse_up",
      tool({
        description: "Release the left mouse button",
        inputSchema: playwrightTools.mouseUpSchema,
        execute: async (args) => withSnapshot(playwrightTools.mouseUp.bind(playwrightTools), args),
      }),
    ),
    browser_select_dropdown_option: maybeWrapTool(
      "browser_select_dropdown_option",
      tool({
        description: "Select an option from a dropdown",
        inputSchema: playwrightTools.selectDropdownOptionSchema,
        execute: async (args) =>
          withSnapshot(playwrightTools.selectDropdownOption.bind(playwrightTools), args),
      }),
    ),
    browser_stop: maybeWrapTool(
      "browser_stop",
      tool({
        description: "Stop the user flow test",
        inputSchema: playwrightTools.stopSchema,
        execute: async (args) => playwrightTools.stop(args),
      }),
    ),
    browser_drag_and_drop: maybeWrapTool(
      "browser_drag_and_drop",
      tool({
        description: "Drag an element and drop it onto another element",
        inputSchema: playwrightTools.dragAndDropSchema,
        execute: async (args) =>
          withSnapshot(playwrightTools.dragAndDrop.bind(playwrightTools), args),
      }),
    ),
    browser_hover: maybeWrapTool(
      "browser_hover",
      tool({
        description: "Hover over an element",
        inputSchema: playwrightTools.hoverSchema,
        execute: async (args) => withSnapshot(playwrightTools.hover.bind(playwrightTools), args),
      }),
    ),
    browser_upload_file: maybeWrapTool(
      "browser_upload_file",
      tool({
        description: "Upload a file",
        inputSchema: playwrightTools.uploadFileSchema,
        execute: async (args) =>
          withSnapshot(playwrightTools.uploadFile.bind(playwrightTools), args),
      }),
    ),
    browser_trigger_blur: maybeWrapTool(
      "browser_trigger_blur",
      tool({
        description:
          "Trigger a blur event by clicking on the body. Useful for when an element needs to lose focus.",
        inputSchema: playwrightTools.triggerBlurSchema,
        execute: async (args) =>
          withSnapshot(playwrightTools.triggerBlur.bind(playwrightTools), args),
      }),
    ),
    get_unique_value: maybeWrapTool(
      "get_unique_value",
      tool({
        description: "Generate a unique value by appending a shortid to a prefix",
        inputSchema: playwrightTools.getUniqueValueSchema,
        execute: async (args) => playwrightTools.getUniqueValue(args),
      }),
    ),
  };

  return {
    tools,
    getPendingCacheData: () => playwrightTools.pendingCacheData,
    clearPendingCacheData: () => {
      playwrightTools.pendingCacheData = null;
    },
  };
}

class PlaywrightTools {
  private page: Page;
  private currentStep;
  private abortController?: AbortController;
  public pendingCacheData: Record<string, string> | null = null;

  constructor(page: Page, settings: ToolSettings = {}) {
    const { currentStep, abortController } = settings;
    // Flag to indicate CUA mode is enabled on the tools instance
    this.cuaEnabled = !!settings.cua;

    this.page = page;
    this.currentStep = currentStep;
    this.abortController = abortController;
  }

  private cuaEnabled: boolean = false;

  public async getSnapshot() {
    const snapshot = await this.page.ariaSnapshot({ mode: "ai", timeout: SNAPSHOT_TIMEOUT });
    return `url: ${this.page.url()}\n\n${snapshot}`;
  }

  public navigateSchema = z.object({
    url: z.string().describe("The URL to navigate to"),
    reasoning: z.string().describe("A quick one-line reasoning behind this action"),
    doesActionAdvanceUsTowardsGoal: z
      .boolean()
      .describe(
        '"true" indicates high confidence that this action will advance us towards the goal. "false" indicates low confidence and could be an AI hallucination.',
      ),
  });
  public async navigate({ url }: z.infer<typeof this.navigateSchema>) {
    await this.page.goto(url, { waitUntil: "load" });
    return { success: true, url };
  }

  public clickSchema = z.object({
    ref: z.string().describe("The ref of the element to click"),
    elementDescription: z
      .string()
      .describe("A description of the element to click, used for debugging"),
    button: z
      .enum(["left", "right", "middle"])
      .optional()
      .describe("Button to click, defaults to left"),
    doubleClick: z
      .boolean()
      .optional()
      .describe("Whether to perform a double click instead of a single click"),
    reasoning: z.string().describe("A quick one-line reasoning behind this action"),
    doesActionAdvanceUsTowardsGoal: z
      .boolean()
      .describe(
        '"true" indicates high confidence that this action will advance us towards the goal. "false" indicates low confidence and could be an AI hallucination.',
      ),
  });
  public async click({
    ref,
    elementDescription,
    button,
    doubleClick,
  }: z.infer<typeof this.clickSchema>) {
    const locator = this.page.locator(`aria-ref=${ref}`).describe(elementDescription);
    let cachedLocator = "";

    if (this.currentStep) {
      cachedLocator = await this.resolveLocator(locator);
    }

    if (doubleClick) {
      await locator.dblclick({ button, timeout: LOCATOR_ACTION_TIMEOUT });
    } else {
      await locator.click({ button, timeout: LOCATOR_ACTION_TIMEOUT });
    }

    this.prepareCacheData(cachedLocator, doubleClick ? "dblclick" : "click", elementDescription);

    return {
      success: true,
    };
  }

  public typeSchema = z.object({
    ref: z.string().describe("The ref of the element to type into"),
    elementDescription: z.string().describe("A description of the element, used for debugging"),
    text: z.string().describe("The text to type"),
    reasoning: z.string().describe("A quick one-line reasoning behind this action"),
    doesActionAdvanceUsTowardsGoal: z
      .boolean()
      .describe(
        '"true" indicates high confidence that this action will advance us towards the goal. "false" indicates low confidence and could be an AI hallucination.',
      ),
  });
  public async type({ ref, elementDescription, text }: z.infer<typeof this.typeSchema>) {
    const locator = this.page.locator(`aria-ref=${ref}`).describe(elementDescription);
    let cachedLocator = "";

    if (this.currentStep) {
      cachedLocator = await this.resolveLocator(locator);
    }

    await locator.fill(text, { timeout: LOCATOR_ACTION_TIMEOUT });

    this.prepareCacheData(cachedLocator, "fill", elementDescription, text);

    return {
      success: true,
      text,
    };
  }

  public screenshotSchema = z.object({
    fullPage: z.boolean().describe("Whether to take a screenshot of the full scrollable page"),
    reasoning: z.string().describe("A quick one-line reasoning behind this action"),
  });
  public async takeScreenshot({ fullPage: _fullPage }: z.infer<typeof this.screenshotSchema>) {
    // temporarily disabling fullPage as it sometimes causes issues with vision based models if dimension is too large.
    // we can re-enable this in the future with some dimension checks and optimizations if needed
    const screenshot = (await this.page.screenshot({ fullPage: false })).toString("base64");
    return screenshot;
  }

  public pressKeySchema = z.object({
    key: z
      .string()
      .describe("Name of the key to press or a character to generate, such as `ArrowLeft` or `a`"),
  });
  public async pressKey({ key }: z.infer<typeof this.pressKeySchema>) {
    await this.page.keyboard.press(key);
    return { success: true, key };
  }

  public async goBack() {
    await this.page.goBack();
    return { success: true };
  }

  public async goForward() {
    await this.page.goForward();
    return { success: true };
  }

  public async reload() {
    await this.page.reload({ waitUntil: "load" });
    return { success: true };
  }

  public waitSchema = z.object({
    timeout: z.number().describe("Time to wait in milliseconds"),
    reasoning: z.string().describe("A quick one-line reasoning behind this action"),
  });
  public async wait({ timeout }: z.infer<typeof this.waitSchema>) {
    await this.page.waitForTimeout(timeout);
    return {
      success: true,
      timeout,
      message: `Waited for ${timeout}ms. You can either 1. wait more or 2. retry a previous action or 3. try a new action.`,
    };
  }

  public mouseMoveSchema = z.object({
    x: z.number().describe("x-coordinate to move to"),
    y: z.number().describe("y-coordinate to move to"),
    reasoning: z.string().describe("A quick one-line reasoning behind this action"),
  });
  public async mouseMove({ x, y }: z.infer<typeof this.mouseMoveSchema>) {
    await this.page.mouse.move(x, y);
    return { success: true };
  }

  public clickAtSchema = z.object({
    x: z.number().describe("x-coordinate to click at"),
    y: z.number().describe("y-coordinate to click at"),
    button: z
      .enum(["left", "right", "middle"])
      .optional()
      .describe("Mouse button to click with"),
    reasoning: z.string().describe("A quick one-line reasoning behind this action"),
    doesActionAdvanceUsTowardsGoal: z
      .boolean()
      .describe(
        '"true" indicates high confidence that this action will advance us towards the goal. "false" indicates low confidence and could be an AI hallucination.',
      ),
  });

  public async clickAt({ x, y, button }: z.infer<typeof this.clickAtSchema>) {
    // For coordinate-based clicks we use low-level mouse APIs
    const snapshotBefore = await this.getSnapshot();

    // Minimal pending cache data - updated later if a locator-based fallback is found
    this.pendingCacheData = {
      action: "click",
      description: `click@${x},${y}`,
    };

    try {
      await this.page.mouse.click(x, y, { button: (button as any) ?? "left" });

      // Verify the action had an observable effect; if not, we'll fall back below
      await verifyActionEffect(this.page, "click", snapshotBefore);

      return {
        success: true,
        x,
        y,
        confidence: 0.9,
        metadata: { method: "coordinate" },
      };
    } catch (err) {
      // Attempt robust locator-based fallback: check for nearest aria-ref around the point
      try {
        const ariaRef = await this.page.evaluate(
          ({ x, y }: { x: number; y: number }) => {
            const el = document.elementFromPoint(x, y) as HTMLElement | null;
            if (!el) return null;
            let cur: HTMLElement | null = el;
            while (cur) {
              if (cur.hasAttribute("aria-ref")) return cur.getAttribute("aria-ref");
              cur = cur.parentElement;
            }
            return null;
          },
          { x, y },
        );

        if (ariaRef) {
          const locator = this.page.locator(`aria-ref=${ariaRef}`);
          await locator.click({ timeout: LOCATOR_ACTION_TIMEOUT });
          // Update cache info with reliable locator
          this.pendingCacheData = {
            action: "click",
            description: `click@${x},${y}`,
            locator: `aria-ref=${ariaRef}`,
          };

          // Verify effect after fallback
          await verifyActionEffect(this.page, "click", snapshotBefore);

          return {
            success: true,
            x,
            y,
            confidence: 0.75,
            metadata: { method: "coordinate", fallback: "aria-ref", ariaRef },
          };
        }

        // As a last resort, try invoking elementFromPoint click via evaluate
        const clicked = await this.page.evaluate(
          ({ x, y }: { x: number; y: number }) => {
            const el = document.elementFromPoint(x, y) as HTMLElement | null;
            if (!el) return false;
            (el as HTMLElement).click();
            return true;
          },
          { x, y },
        );

        if (clicked) {
          await verifyActionEffect(this.page, "click", snapshotBefore);
          return {
            success: true,
            x,
            y,
            confidence: 0.6,
            metadata: { method: "coordinate", fallback: "elementFromPoint" },
          };
        }
      } catch (fallbackErr) {
        // swallow fallback errors and return failure below
      }

      return {
        success: false,
        x,
        y,
        confidence: 0.1,
        metadata: { method: "coordinate", error: String(err) },
      };
    }
  }

  public mouseDownSchema = z.object({
    reasoning: z.string().describe("A quick one-line reasoning behind this action"),
  });
  public async mouseDown(_: z.infer<typeof this.mouseDownSchema>) {
    await this.page.mouse.down();
    return { success: true };
  }

  public mouseUpSchema = z.object({
    reasoning: z.string().describe("A quick one-line reasoning behind this action"),
  });
  public async mouseUp(_: z.infer<typeof this.mouseUpSchema>) {
    await this.page.mouse.up();
    return { success: true };
  }

  public selectDropdownOptionSchema = z.object({
    ref: z.string().describe("The ref of the dropdown element to select from"),
    elementDescription: z
      .string()
      .describe("A description of the dropdown element, used for debugging"),
    value: z.string().describe("The value of the option to select"),
    reasoning: z.string().describe("A quick one-line reasoning behind this action"),
    doesActionAdvanceUsTowardsGoal: z
      .boolean()
      .describe(
        '"true" indicates high confidence that this action will advance us towards the goal. "false" indicates low confidence and could be an AI hallucination.',
      ),
  });
  public async selectDropdownOption({
    ref,
    elementDescription,
    value,
  }: z.infer<typeof this.selectDropdownOptionSchema>) {
    const locator = this.page.locator(`aria-ref=${ref}`).describe(elementDescription);
    let cachedLocator = "";

    if (this.currentStep) {
      cachedLocator = await this.resolveLocator(locator);
    }

    await locator.selectOption(value, { timeout: LOCATOR_ACTION_TIMEOUT });

    this.prepareCacheData(cachedLocator, "selectOption", elementDescription, value);

    return { success: true, value };
  }

  public stopSchema = z.object({
    reasoning: z.string().describe("A quick one-line reasoning behind this action"),
  });
  public async stop(_: z.infer<typeof this.stopSchema>) {
    const DELAY = STOP_DELAY; // 3 seconds
    // brief sleep to ensure any ongoing navigation or actions are complete
    // In future we could add graceful stop logic here
    await new Promise((resolve) => setTimeout(resolve, DELAY));
    if (this.abortController) {
      this.abortController.abort();
    }
    return { success: true, message: "Execution stopped" };
  }

  public dragAndDropSchema = z.object({
    sourceRef: z.string().describe("The ref of the element to drag"),
    sourceElementDescription: z
      .string()
      .describe("A description of the source element being dragged, used for debugging"),
    targetRef: z.string().describe("The ref of the element to drop onto"),
    targetElementDescription: z
      .string()
      .describe("A description of the target element to drop onto, used for debugging"),
    reasoning: z.string().describe("A quick one-line reasoning behind this action"),
    doesActionAdvanceUsTowardsGoal: z
      .boolean()
      .describe(
        '"true" indicates high confidence that this action will advance us towards the goal. "false" indicates low confidence and could be an AI hallucination.',
      ),
  });
  public async dragAndDrop({
    sourceRef,
    sourceElementDescription,
    targetRef,
    targetElementDescription,
  }: z.infer<typeof this.dragAndDropSchema>) {
    const sourceLocator = this.page
      .locator(`aria-ref=${sourceRef}`)
      .describe(sourceElementDescription);
    const targetLocator = this.page
      .locator(`aria-ref=${targetRef}`)
      .describe(targetElementDescription);

    // Use two hover steps to ensure dragover events fire correctly across browsers
    await sourceLocator.hover({ timeout: LOCATOR_ACTION_TIMEOUT });
    await this.page.mouse.down();
    await targetLocator.hover({ timeout: LOCATOR_ACTION_TIMEOUT });
    await targetLocator.hover({ timeout: LOCATOR_ACTION_TIMEOUT });
    await this.page.mouse.up();

    return {
      success: true,
    };
  }

  public hoverSchema = z.object({
    ref: z.string().describe("The ref of the element to hover over"),
    elementDescription: z
      .string()
      .describe("A description of the element to hover, used for debugging"),
    reasoning: z.string().describe("A quick one-line reasoning behind this action"),
    doesActionAdvanceUsTowardsGoal: z
      .boolean()
      .describe(
        '"true" indicates high confidence that this action will advance us towards the goal. "false" indicates low confidence and could be an AI hallucination.',
      ),
  });
  public async hover({ ref, elementDescription }: z.infer<typeof this.hoverSchema>) {
    const locator = this.page.locator(`aria-ref=${ref}`).describe(elementDescription);
    let cachedLocator = "";

    if (this.currentStep) {
      cachedLocator = await this.resolveLocator(locator);
    }

    await locator.hover({ timeout: LOCATOR_ACTION_TIMEOUT });

    this.prepareCacheData(cachedLocator, "hover", elementDescription);

    return {
      success: true,
    };
  }

  public uploadFileSchema = z.object({
    ref: z.string().describe('The ref of the "button" that triggers a FileChooser to upload files'),
    elementDescription: z.string().describe("A description of the element, used for debugging"),
    filePaths: z.array(z.string()).describe("Array of absolute file paths to upload"),
    reasoning: z.string().describe("A quick one-line reasoning behind this action"),
    doesActionAdvanceUsTowardsGoal: z
      .boolean()
      .describe(
        '"true" indicates high confidence that this action will advance us towards the goal. "false" indicates low confidence and could be an AI hallucination.',
      ),
  });
  public async uploadFile({
    ref,
    elementDescription,
    filePaths, // This is not a full path. It accepts a string filename which should be available in `uploads` directory
  }: z.infer<typeof this.uploadFileSchema>) {
    const locator = this.page.locator(`aria-ref=${ref}`).describe(elementDescription);

    // We expect to find these files in the `./uploads` directory if no base path is configured
    const uploadBasePath = getConfig().uploadBasePath || "./uploads";
    const prefixedFilePaths = filePaths.map((filePath) => `${uploadBasePath}/${filePath}`);

    // File uploads are not cached for now as it needs a two step process
    // We can solve this later by introducing multi-action caching if needed
    const fileChooserPromise = this.page.waitForEvent("filechooser");
    await locator.click({ timeout: LOCATOR_ACTION_TIMEOUT });
    const fileChooser = await fileChooserPromise;
    await fileChooser.setFiles(prefixedFilePaths, {
      timeout: LOCATOR_ACTION_TIMEOUT,
    });

    return {
      success: true,
      prefixedFilePaths,
    };
  }

  public triggerBlurSchema = z.object({
    reasoning: z.string().describe("A quick one-line reasoning behind this action"),
    doesActionAdvanceUsTowardsGoal: z
      .boolean()
      .describe(
        '"true" indicates high confidence that this action will advance us towards the goal. "false" indicates low confidence and could be an AI hallucination.',
      ),
  });
  public async triggerBlur(_args: z.infer<typeof this.triggerBlurSchema>) {
    await this.page.locator("body").click({ position: { x: 0, y: 0 } });

    return {
      success: true,
    };
  }

  public getUniqueValueSchema = z.object({
    prefix: z.string().describe('The prefix to prepend to the unique id, e.g. "Topic", "Username"'),
  });
  public async getUniqueValue({ prefix }: z.infer<typeof this.getUniqueValueSchema>) {
    const uniqueValue = `${prefix} ${shortid.generate()}`;
    return { success: true, value: uniqueValue };
  }

  private async resolveLocator(locator: Locator) {
    let generatedLocator = "";
    try {
      generatedLocator = (await locator.normalize()).toString();
    } catch (e) {
      logger.error({ err: e }, "Error generating locator");
    }
    return generatedLocator;
  }

  /**
   * Prepares cache data for a step action. Stores it on the instance
   * instead of writing to Redis directly. The caller (runSteps in index.ts)
   * decides whether to persist based on a logic (for now the number of tool calls).
   */
  private prepareCacheData(
    cachedLocator: string,
    action: string,
    elementDescription: string,
    value?: string,
  ) {
    if (!this.currentStep) {
      return;
    }

    const ACTIONS_THAT_REQUIRE_NO_LOCATOR = ["waitForText"];

    // Skip caching if no locator is provided, unless it's an action that doesn't require a locator
    if (!cachedLocator && ACTIONS_THAT_REQUIRE_NO_LOCATOR.indexOf(action) === -1) {
      return;
    }

    /**
     *  If the current step's data contains values that are also present in the generated locator, it's likely that the locator is overfitted to those specific values and may not be reusable in future runs.
     *  In such cases, we should avoid caching to prevent storing non-reusable locators.
     */
    let isCacheable = true;
    if (this.currentStep.data && cachedLocator) {
      for (const key in this.currentStep.data) {
        const dataValue = this.currentStep.data[key];
        if (cachedLocator.includes(dataValue)) {
          isCacheable = false;
          break;
        }
      }
    }

    if (isCacheable) {
      const cacheData: Record<string, string> = {
        action,
        description: elementDescription,
      };

      if (cachedLocator) {
        cacheData.locator = cachedLocator;
      }

      if (value) {
        cacheData.value = value;
      }

      this.pendingCacheData = cacheData;
    }
  }
}
