import crypto from 'node:crypto';
import type {
  IContentGenerationProvider,
  ProviderGenerationInput,
  ProviderGenerationOutput,
} from './provider.interface.js';
import type {
  BlogPostStructure,
  CarouselStructure,
  InstagramReelStructure,
  LinkedInPostStructure,
  StructuredContent,
} from './types.js';

/**
 * Deterministic Mock Content Generation Provider (V1 ₹0 Local Model)
 */
export class MockContentGenerationProvider implements IContentGenerationProvider {
  public name = 'mock-template-copywriter-v1';

  public async generateDraft(input: ProviderGenerationInput): Promise<ProviderGenerationOutput> {
    const startTime = Date.now();
    const { strategy, contentType, variant, revisionReason } = input;

    const topicTitle = strategy.title.replace('Content Strategy: ', '').trim();
    const keywordTrigger = strategy.ctaStrategy.suggestedKeywordTrigger || 'FLOW';

    let title = `${topicTitle} — ${variant} Execution`;
    let hookText = '';
    let primaryBody = '';
    let caption = '';
    let callToActionText = '';
    let hashtags: string[] = ['#instaflow', '#creatortools', '#leadgen', '#instagramgrowth'];
    let visualSuggestions: string[] = ['Clear high-contrast text overlay', 'Screen recording of comment-to-DM trigger'];
    let structuredContent: StructuredContent;

    switch (contentType) {
      case 'INSTAGRAM_REEL':
      case 'YOUTUBE_SHORT': {
        const spokenHook =
          variant === 'STORYTELLING'
            ? `I used to spend 3 hours a day manually replying to Instagram DMs until I automated this workflow.`
            : `Still manually typing links in your Instagram DMs? Here is how to automate it in 30 seconds.`;

        const reelStructure: InstagramReelStructure = {
          hook: {
            spokenHook,
            visualHook: 'Creator looking at phone overwhelmed with direct messages, then smiling as automation delivers template.',
            onScreenTitle: `Automate Your Instagram DMs (${topicTitle})`,
          },
          beats: [
            {
              beatNumber: 1,
              timestampSeconds: '0:00 - 0:05',
              spokenScript: spokenHook,
              visualDirection: 'Talking head shot with text hook on screen.',
              onScreenText: 'Stop Doing Manual DMs',
            },
            {
              beatNumber: 2,
              timestampSeconds: '0:05 - 0:15',
              spokenScript: `When followers comment on your Reels, InstaFlow instantly sends the resource link directly into their inbox.`,
              visualDirection: 'Cut to screen recording of automated keyword trigger.',
              onScreenText: 'Instant Keyword Trigger',
            },
            {
              beatNumber: 3,
              timestampSeconds: '0:15 - 0:25',
              spokenScript: `You don't lose leads to link-in-bio bounce rates, and your audience gets value in zero seconds.`,
              visualDirection: 'Split screen comparing 0-second delivery vs slow manual typing.',
              onScreenText: '0-Second Delivery',
            },
            {
              beatNumber: 4,
              timestampSeconds: '0:25 - 0:30',
              spokenScript: `Comment '${keywordTrigger}' below and I will send you the complete step-by-step setup blueprint right now!`,
              visualDirection: 'Creator points down to comment section as keyword animation pops.',
              onScreenText: `Comment '${keywordTrigger}' Below`,
            },
          ],
          callToAction: {
            spokenCta: `Comment '${keywordTrigger}' below for the instant blueprint!`,
            keywordTrigger,
            visualEnding: `Comment '${keywordTrigger}' on this Reel.`,
          },
          caption: `Stop losing leads to manual DM chaos.\n\nAutomate your lead magnet delivery directly inside Instagram DMs.\n\nComment "${keywordTrigger}" and I'll send you the full guide immediately! 👇\n\n#instagramautomation #creatoreconomy #leadgeneration`,
          suggestedAudioType: 'TALKING_HEAD',
        };

        hookText = spokenHook;
        primaryBody = reelStructure.beats.map((b) => `[${b.timestampSeconds}] ${b.spokenScript}`).join('\n');
        caption = reelStructure.caption;
        callToActionText = reelStructure.callToAction.spokenCta;
        structuredContent = reelStructure;
        break;
      }

      case 'INSTAGRAM_CAROUSEL':
      case 'LINKEDIN_CAROUSEL': {
        hookText = `How to Automate Lead Delivery on Instagram (Without Losing Personal Touch)`;
        const carouselStructure: CarouselStructure = {
          slides: [
            {
              slideNumber: 1,
              headline: `The Instagram DM Funnel Blueprint`,
              bodyPoints: [`Why link-in-bio forms lose high volumes of potential leads`, `How keyword DM automations solve the drop-off`],
              visualLayoutNote: 'Bold contrasting headline with phone illustration',
              slideType: 'HOOK',
            },
            {
              slideNumber: 2,
              headline: 'Step 1: The Comment Trigger',
              bodyPoints: ['Ask viewers to comment a specific keyword on your post', 'Meta API registers the keyword instantly'],
              visualLayoutNote: 'Visual mockup of Instagram comment section',
              slideType: 'TACTIC',
            },
            {
              slideNumber: 3,
              headline: 'Step 2: Instant Delivery',
              bodyPoints: ['InstaFlow sends the resource link within seconds', 'No waiting, no friction, no lost prospects'],
              visualLayoutNote: 'Mockup of DM inbox with deliverable link',
              slideType: 'TACTIC',
            },
            {
              slideNumber: 4,
              headline: 'Step 3: Qualification Flow',
              bodyPoints: ['Engage high-intent leads with natural qualifying questions', 'Collect emails or direct to calendar'],
              visualLayoutNote: 'Flowchart of qualification branch',
              slideType: 'TACTIC',
            },
            {
              slideNumber: 5,
              headline: `Get The Free Setup Template`,
              bodyPoints: [`Comment "${keywordTrigger}" below to receive the complete funnel guide!`],
              visualLayoutNote: 'Large CTA slide with highlighted keyword',
              slideType: 'CTA',
            },
          ],
          caption: `Still sending people to a link in bio?\n\nHere is how top creators automate their entire lead delivery directly in Instagram DMs.\n\nSwipe through the 5-step blueprint.\n\nComment "${keywordTrigger}" to get the setup template!`,
          callToActionSlide: {
            headline: `Ready to automate your DMs?`,
            actionInstruction: `Comment "${keywordTrigger}" below to get the full template.`,
            keywordTrigger,
          },
        };

        primaryBody = carouselStructure.slides.map((s) => `Slide ${s.slideNumber}: ${s.headline}\n${s.bodyPoints.join('\n')}`).join('\n\n');
        caption = carouselStructure.caption;
        callToActionText = carouselStructure.callToActionSlide.actionInstruction;
        structuredContent = carouselStructure;
        break;
      }

      case 'LINKEDIN_POST': {
        hookText = `Most creators lose a significant portion of their potential leads between their content and their link-in-bio.`;
        const linkedinStructure: LinkedInPostStructure = {
          hookLines: [
            hookText,
            `Here is the exact workflow modern creators are using instead:`,
          ],
          coreInsight: `Friction kills conversion. Asking users to leave Instagram, click a profile link, and fill a form causes massive drop-off.`,
          bulletTakeaways: [
            `1. Keyword Comment Triggers: Viewers comment a single word to request resources.`,
            `2. Instant DM Dispatch: InstaFlow delivers the template inside direct messages in 2 seconds.`,
            `3. Frictionless Opt-in: Leads receive value immediately where they already are.`,
          ],
          closingQuestion: `Are you still using traditional bio links for lead magnets?`,
          callToAction: `Try InstaFlow free at https://instaflow.io to streamline your funnel.`,
        };

        primaryBody = `${linkedinStructure.coreInsight}\n\n${linkedinStructure.bulletTakeaways.join('\n')}\n\n${linkedinStructure.closingQuestion}`;
        caption = `${linkedinStructure.hookLines.join('\n')}\n\n${primaryBody}\n\n${linkedinStructure.callToAction}`;
        callToActionText = linkedinStructure.callToAction;
        structuredContent = linkedinStructure;
        break;
      }

      case 'BLOG_POST':
      case 'CASE_STUDY':
      default: {
        hookText = `A Comprehensive Guide to Automating Instagram Direct Message Lead Capture`;
        const blogStructure: BlogPostStructure = {
          h1Title: hookText,
          metaDescription: `Learn how to turn Instagram comments into automated leads with zero manual DM follow-ups.`,
          introduction: `Managing inbound leads manually on Instagram is one of the biggest bottlenecks for creators and agencies. Here is how modern automation transforms that pipeline.`,
          sections: [
            {
              h2Heading: `Why Manual DM Follow-Ups Fail to Scale`,
              bodyParagraphs: [
                `When a Reel gets traction, hundreds of followers comment requesting templates or guides. Answering each manually takes hours and results in delayed responses.`,
              ],
              calloutTip: `Fast response times dramatically improve creator engagement rates.`,
            },
            {
              h2Heading: `Building Your Automated Keyword Workflow`,
              bodyParagraphs: [
                `By pairing keyword comment triggers with automated delivery, InstaFlow handles the initial dispatch instantly while preserving personal relationships.`,
              ],
            },
          ],
          conclusion: `Automating repetitive DM tasks allows creators to focus on high-value conversations and content creation.`,
          finalCta: `Start automating your Instagram workflows with InstaFlow today.`,
        };

        primaryBody = blogStructure.sections.map((s) => `## ${s.h2Heading}\n\n${s.bodyParagraphs.join('\n\n')}`).join('\n\n');
        caption = blogStructure.metaDescription;
        callToActionText = blogStructure.finalCta;
        structuredContent = blogStructure;
        break;
      }
    }

    if (revisionReason) {
      title = `${title} (Revised: ${revisionReason})`;
    }

    const durationMs = Date.now() - startTime;
    const payloadHash = crypto
      .createHash('sha256')
      .update(`${strategy.id}::${contentType}::${variant}::${hookText}`)
      .digest('hex');

    return {
      title,
      hookText,
      primaryBody,
      caption,
      callToActionText,
      keywordTrigger,
      hashtags,
      visualSuggestions,
      structuredContent,
      generationMetadata: {
        providerName: this.name,
        modelName: 'deterministic-template-engine-v1',
        durationMs,
        payloadHash,
      },
    };
  }
}
