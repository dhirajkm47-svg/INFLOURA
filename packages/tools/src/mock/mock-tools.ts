import { z } from 'zod';
import type { ITool } from '../interfaces/index.js';
import type {
  ToolCategory,
  ToolRiskLevel,
  ToolAvailabilityStatus,
  ToolContext,
} from '../types/index.js';

/**
 * 1. Mock Read-Only Tool: Calculates trend score from keywords
 */
export const TrendReaderInputSchema = z.object({
  topic: z.string().min(1),
  limit: z.number().int().positive().optional(),
});

export const TrendReaderOutputSchema = z.object({
  topic: z.string(),
  score: z.number(),
  items: z.array(z.string()),
});

export type TrendReaderInput = z.infer<typeof TrendReaderInputSchema>;
export type TrendReaderOutput = z.infer<typeof TrendReaderOutputSchema>;

export class MockTrendReaderTool implements ITool<TrendReaderInput, TrendReaderOutput> {
  public readonly name = 'mock_trend_reader';
  public readonly description = 'Reads and scores market trends for a topic';
  public readonly version = '1.0.0';
  public readonly category: ToolCategory = 'TREND_INTELLIGENCE';
  public readonly riskLevel: ToolRiskLevel = 'READ_ONLY';
  public readonly requiredScopes = ['trends:read'];
  public readonly requiresApproval = false;
  public readonly inputSchema = TrendReaderInputSchema;
  public readonly outputSchema = TrendReaderOutputSchema;

  async checkAvailability(): Promise<ToolAvailabilityStatus> {
    return 'AVAILABLE';
  }

  async execute(input: TrendReaderInput, _context: ToolContext): Promise<TrendReaderOutput> {
    return {
      topic: input.topic,
      score: 0.88,
      items: [`${input.topic} item 1`, `${input.topic} item 2`],
    };
  }
}

/**
 * 2. Mock Low-Risk Write Tool: Saves an internal draft
 */
export const DraftSaverInputSchema = z.object({
  title: z.string().min(1),
  body: z.string().min(1),
});

export const DraftSaverOutputSchema = z.object({
  draftId: z.string(),
  saved: z.boolean(),
});

export type DraftSaverInput = z.infer<typeof DraftSaverInputSchema>;
export type DraftSaverOutput = z.infer<typeof DraftSaverOutputSchema>;

export class MockDraftSaverTool implements ITool<DraftSaverInput, DraftSaverOutput> {
  public readonly name = 'mock_draft_saver';
  public readonly description = 'Saves internal content drafts';
  public readonly version = '1.0.0';
  public readonly category: ToolCategory = 'CONTENT_STORAGE';
  public readonly riskLevel: ToolRiskLevel = 'LOW_RISK_WRITE';
  public readonly requiredScopes = ['content:write'];
  public readonly requiresApproval = false;
  public readonly inputSchema = DraftSaverInputSchema;
  public readonly outputSchema = DraftSaverOutputSchema;
  public writeCount = 0;

  async checkAvailability(): Promise<ToolAvailabilityStatus> {
    return 'AVAILABLE';
  }

  async execute(_input: DraftSaverInput, _context: ToolContext): Promise<DraftSaverOutput> {
    this.writeCount++;
    return {
      draftId: `draft_${Date.now()}`,
      saved: true,
    };
  }
}

/**
 * 3. Mock External Action Tool with Approval Requirement
 * MANDATORY REQUIREMENT 17: execute() increments executionCount.
 * When called through executor, APPROVAL_REQUIRED must be returned and executionCount MUST remain 0!
 */
export const SocialPublisherInputSchema = z.object({
  platform: z.enum(['LINKEDIN', 'TWITTER', 'INSTAGRAM']),
  text: z.string().min(1),
});

export const SocialPublisherOutputSchema = z.object({
  published: z.boolean(),
  postId: z.string(),
});

export type SocialPublisherInput = z.infer<typeof SocialPublisherInputSchema>;
export type SocialPublisherOutput = z.infer<typeof SocialPublisherOutputSchema>;

export class MockSocialPublisherTool
  implements ITool<SocialPublisherInput, SocialPublisherOutput>
{
  public readonly name = 'mock_social_publisher';
  public readonly description = 'Publishes social media posts to external platforms';
  public readonly version = '1.0.0';
  public readonly category: ToolCategory = 'PUBLISHING';
  public readonly riskLevel: ToolRiskLevel = 'EXTERNAL_ACTION';
  public readonly requiredScopes = ['outbox:write'];
  public readonly requiresApproval = true;
  public readonly inputSchema = SocialPublisherInputSchema;
  public readonly outputSchema = SocialPublisherOutputSchema;
  public executionCount = 0;

  async checkAvailability(): Promise<ToolAvailabilityStatus> {
    return 'AVAILABLE';
  }

  async execute(
    _input: SocialPublisherInput,
    _context: ToolContext
  ): Promise<SocialPublisherOutput> {
    this.executionCount++;
    return {
      published: true,
      postId: `post_${Date.now()}`,
    };
  }
}

/**
 * 4. Mock Failing Tool
 */
export class MockFailingTool implements ITool<{ shouldFail: boolean }, { result: string }> {
  public readonly name = 'mock_failing_tool';
  public readonly description = 'Always throws an error during execution';
  public readonly version = '1.0.0';
  public readonly category: ToolCategory = 'ANALYTICS';
  public readonly riskLevel: ToolRiskLevel = 'READ_ONLY';
  public readonly requiredScopes: string[] = [];
  public readonly requiresApproval = false;
  public readonly inputSchema = z.object({ shouldFail: z.boolean() });

  async checkAvailability(): Promise<ToolAvailabilityStatus> {
    return 'AVAILABLE';
  }

  async execute(): Promise<{ result: string }> {
    throw new Error('Simulated internal execution failure');
  }
}

/**
 * 5. Mock Unavailable Tool
 */
export class MockUnavailableTool implements ITool<Record<string, unknown>, Record<string, unknown>> {
  public readonly name = 'mock_unavailable_tool';
  public readonly description = 'Tool that is currently disabled or unavailable';
  public readonly version = '1.0.0';
  public readonly category: ToolCategory = 'WEB_RESEARCH';
  public readonly riskLevel: ToolRiskLevel = 'READ_ONLY';
  public readonly requiredScopes: string[] = [];
  public readonly requiresApproval = false;
  public readonly inputSchema = z.object({ query: z.string() });

  async checkAvailability(): Promise<ToolAvailabilityStatus> {
    return 'UNAVAILABLE';
  }

  async execute(): Promise<Record<string, unknown>> {
    return { data: 'should not be reached' };
  }
}

/**
 * 6. Mock Slow Tool for Timeout & Cancellation Testing
 */
export class MockSlowTool implements ITool<{ delayMs: number }, { completed: boolean }> {
  public readonly name = 'mock_slow_tool';
  public readonly description = 'Tool that sleeps to test timeouts and cancellations';
  public readonly version = '1.0.0';
  public readonly category: ToolCategory = 'WEB_RESEARCH';
  public readonly riskLevel: ToolRiskLevel = 'READ_ONLY';
  public readonly requiredScopes: string[] = [];
  public readonly requiresApproval = false;
  public readonly inputSchema = z.object({ delayMs: z.number().int().min(0) });

  async checkAvailability(): Promise<ToolAvailabilityStatus> {
    return 'AVAILABLE';
  }

  async execute(
    input: { delayMs: number },
    _context: ToolContext
  ): Promise<{ completed: boolean }> {
    await new Promise((resolve) => setTimeout(resolve, input.delayMs));
    return { completed: true };
  }
}

/**
 * 7. Mock Tool with Invalid Output (Mismatched Output Schema)
 */
export class MockInvalidOutputTool implements ITool<{ ping: string }, { expectedField: number }> {
  public readonly name = 'mock_invalid_output_tool';
  public readonly description = 'Tool that returns output violating its output schema';
  public readonly version = '1.0.0';
  public readonly category: ToolCategory = 'ANALYTICS';
  public readonly riskLevel: ToolRiskLevel = 'READ_ONLY';
  public readonly requiredScopes: string[] = [];
  public readonly requiresApproval = false;
  public readonly inputSchema = z.object({ ping: z.string() });
  public readonly outputSchema = z.object({ expectedField: z.number() });

  async checkAvailability(): Promise<ToolAvailabilityStatus> {
    return 'AVAILABLE';
  }

  async execute(): Promise<any> {
    return { expectedField: 'not-a-number' }; // Violates outputSchema
  }
}
