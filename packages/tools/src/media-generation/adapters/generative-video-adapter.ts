import { z } from 'zod';
import { IdSchema } from '@infloura/schemas';

export const ADAPTER_DECISION_STATUSES = ['ADOPT', 'DEFER', 'REJECT'] as const;
export type AdapterDecisionStatus = (typeof ADAPTER_DECISION_STATUSES)[number];

export interface AdapterEvaluationRecord {
  candidateId: 'ffmpeg' | 'auto_editor' | 'wan_2_2' | 'vace';
  displayName: string;
  upstreamRepository: string;
  license: string;
  commercialUseAllowed: boolean;
  intendedRole: string;
  runtimeDependencies: string[];
  hardwareRequirements: {
    gpuRequired: boolean;
    minVramGb: number;
    approxWeightStorageGb: number;
    windowsSupport: 'NATIVE' | 'COMMUNITY_WORKAROUNDS' | 'LINUX_FIRST';
  };
  operatesWithoutPaidApis: boolean;
  freeFirstViableOnCurrentStack: boolean;
  m5DeterministicCompatible: boolean;
  securityAndSupplyChainNotes: string;
  decision: AdapterDecisionStatus;
  decisionRationale: string;
}

export const ADAPTER_DECISION_MATRIX: Record<
  AdapterEvaluationRecord['candidateId'],
  AdapterEvaluationRecord
> = {
  ffmpeg: {
    candidateId: 'ffmpeg',
    displayName: 'FFmpeg',
    upstreamRepository: 'https://ffmpeg.org / https://git.ffmpeg.org/ffmpeg.git',
    license: 'LGPL v2.1+ or GPL v2+ (build-configuration dependent)',
    commercialUseAllowed: true,
    intendedRole: 'Deterministic multi-clip composition, filtering, audio mixing, subtitle burn-in, H.264/AAC rendering',
    runtimeDependencies: ['ffmpeg binary', 'ffprobe binary'],
    hardwareRequirements: {
      gpuRequired: false,
      minVramGb: 0,
      approxWeightStorageGb: 0.15,
      windowsSupport: 'NATIVE',
    },
    operatesWithoutPaidApis: true,
    freeFirstViableOnCurrentStack: true,
    m5DeterministicCompatible: true,
    securityAndSupplyChainNotes:
      'Wrapped behind M5 VideoEdlCompiler allowlists, execFile argv arrays (no shell interpolation), and workspace-contained filesystem store.',
    decision: 'ADOPT',
    decisionRationale:
      'Already adopted as Infloura M5 deterministic renderer. Zero VRAM, zero model weights, ₹0 local execution, exact frame/rational reproducibility.',
  },
  auto_editor: {
    candidateId: 'auto_editor',
    displayName: 'Auto-Editor (WyattBlue/auto-editor)',
    upstreamRepository: 'https://github.com/WyattBlue/auto-editor',
    license: 'The Unlicense (Public Domain)',
    commercialUseAllowed: true,
    intendedRole: 'Automated silence/motion-based rough-cut segmentation (must still feed M5 EDL rather than bypassing compiler)',
    runtimeDependencies: ['Python / Nim runtime or auto-editor.exe', 'FFmpeg on PATH'],
    hardwareRequirements: {
      gpuRequired: false,
      minVramGb: 0,
      approxWeightStorageGb: 0.05,
      windowsSupport: 'NATIVE',
    },
    operatesWithoutPaidApis: true,
    freeFirstViableOnCurrentStack: true,
    m5DeterministicCompatible: true,
    securityAndSupplyChainNotes:
      'Invokes FFmpeg internally; introduces extra CLI runtime dependency on deployment containers where FFmpeg itself may not be preinstalled.',
    decision: 'DEFER',
    decisionRationale:
      'Permissive Unlicense and CPU-only, but adds Python/CLI runtime coupling without native ScenePlan/EDL integration. Keep behind an optional disabled-by-default rough-cut adapter interface.',
  },
  wan_2_2: {
    candidateId: 'wan_2_2',
    displayName: 'Wan 2.2 (Wan-Video/Wan2.2)',
    upstreamRepository: 'https://github.com/Wan-Video/Wan2.2',
    license: 'Apache 2.0',
    commercialUseAllowed: true,
    intendedRole: 'Optional synthetic B-roll / Text-to-Video & Image-to-Video candidate asset generator (never replaces M5 compositor)',
    runtimeDependencies: ['Python 3.10+', 'PyTorch + CUDA', 'diffusers / wan stack', 'git-lfs', '10GB-80GB+ weights'],
    hardwareRequirements: {
      gpuRequired: true,
      minVramGb: 24,
      approxWeightStorageGb: 11,
      windowsSupport: 'COMMUNITY_WORKAROUNDS',
    },
    operatesWithoutPaidApis: false, // Self-hosting requires dedicated 24GB+ GPU infrastructure not free on CPU tiers
    freeFirstViableOnCurrentStack: false,
    m5DeterministicCompatible: false,
    securityAndSupplyChainNotes:
      'Large external model checkpoints and deep PyTorch/CUDA dependency tree; requires GPU worker tier + strict asset re-ingestion through M4 validation.',
    decision: 'DEFER',
    decisionRationale:
      'Apache 2.0 is commercially viable, but TI2V-5B requires ~10-11GB+ core weights and 24GB VRAM officially (A14B needs up to 80GB VRAM). Incompatible with ₹0/CPU-first deployment. Defer to future GPU-tier asset generator behind disabled adapter.',
  },
  vace: {
    candidateId: 'vace',
    displayName: 'VACE (ali-vilab/VACE)',
    upstreamRepository: 'https://github.com/ali-vilab/VACE',
    license: 'Apache 2.0 (Wan2.1-VACE checkpoints; LTX variants carry RAIL-M)',
    commercialUseAllowed: true,
    intendedRole: 'Masked V2V, Reference-to-Video, regional editing research pipeline',
    runtimeDependencies: ['Linux recommended', 'Python 3.10.13', 'PyTorch >= 2.5.1 + CUDA 12.4/ROCm', 'git-lfs', 'annotator preprocessors'],
    hardwareRequirements: {
      gpuRequired: true,
      minVramGb: 24,
      approxWeightStorageGb: 20,
      windowsSupport: 'LINUX_FIRST',
    },
    operatesWithoutPaidApis: false,
    freeFirstViableOnCurrentStack: false,
    m5DeterministicCompatible: false,
    securityAndSupplyChainNotes:
      'Linux/CUDA-first research repo with annotator preprocessors, multi-license variant checkpoints, and large GPU memory footprint.',
    decision: 'REJECT',
    decisionRationale:
      'Unsuitable for Windows-first / ₹0 free-first V1 runtime: requires Linux-first CUDA stack, PyTorch >= 2.5.1, annotator preprocessors, and 24GB-80GB VRAM.',
  },
};

export const GenerativeAdapterCapabilitySchema = z.object({
  adapterId: z.string().min(1).max(64),
  enabled: z.boolean(),
  supportedCapabilities: z.array(
    z.enum(['ROUGH_CUT_TIMESTAMPS', 'TEXT_TO_VIDEO_CANDIDATE', 'IMAGE_TO_VIDEO_CANDIDATE'])
  ),
  requiresGpu: z.boolean(),
  requiresFfmpeg: z.boolean(),
  producesDirectEdlOutput: z.literal(false),
});
export type GenerativeAdapterCapability = z.infer<typeof GenerativeAdapterCapabilitySchema>;

export const GenerativeAdapterRequestSchema = z
  .object({
    projectId: IdSchema,
    workspaceId: IdSchema,
    correlationId: z.string().min(1).max(190),
    capability: z.enum(['ROUGH_CUT_TIMESTAMPS', 'TEXT_TO_VIDEO_CANDIDATE', 'IMAGE_TO_VIDEO_CANDIDATE']),
    promptOrParameters: z.string().trim().min(1).max(2000),
    maxDurationMs: z.number().int().min(1000).max(30_000).default(5000),
  })
  .strict();
export type GenerativeAdapterRequest = z.infer<typeof GenerativeAdapterRequestSchema>;

export interface GenerativeAdapterResult {
  adapterId: string;
  status: 'SUGGESTION_ONLY' | 'UNAVAILABLE';
  note: string;
  suggestedKeepSegments?: Array<{ startMs: number; endMs: number }> | undefined;
}

/**
 * Provider-neutral boundary for optional generative or rough-cut adapters.
 * Can ONLY propose rough-cut timestamps or unverified synthetic candidate intents;
 * never bypasses M4 validation, M5 EDL compiler, or FFmpeg execution.
 */
export interface IGenerativeVideoEditingAdapter {
  readonly capabilityDeclaration: GenerativeAdapterCapability;
  executeCandidateAction(
    request: GenerativeAdapterRequest
  ): Promise<GenerativeAdapterResult>;
}

export class DisabledGenerativeVideoAdapter implements IGenerativeVideoEditingAdapter {
  public readonly capabilityDeclaration: GenerativeAdapterCapability;

  constructor(adapterId = 'disabled-generative-adapter') {
    this.capabilityDeclaration = GenerativeAdapterCapabilitySchema.parse({
      adapterId,
      enabled: false,
      supportedCapabilities: [],
      requiresGpu: false,
      requiresFfmpeg: false,
      producesDirectEdlOutput: false,
    });
  }

  async executeCandidateAction(
    _request: GenerativeAdapterRequest
  ): Promise<GenerativeAdapterResult> {
    return {
      adapterId: this.capabilityDeclaration.adapterId,
      status: 'UNAVAILABLE',
      note: 'Generative / external video editing adapter is disabled by default.',
    };
  }
}

export class MockGenerativeRoughCutAdapter implements IGenerativeVideoEditingAdapter {
  public readonly capabilityDeclaration: GenerativeAdapterCapability =
    GenerativeAdapterCapabilitySchema.parse({
      adapterId: 'mock-auto-editor-adapter',
      enabled: true,
      supportedCapabilities: ['ROUGH_CUT_TIMESTAMPS'],
      requiresGpu: false,
      requiresFfmpeg: false,
      producesDirectEdlOutput: false,
    });

  async executeCandidateAction(
    request: GenerativeAdapterRequest
  ): Promise<GenerativeAdapterResult> {
    const validated = GenerativeAdapterRequestSchema.parse(request);
    return {
      adapterId: this.capabilityDeclaration.adapterId,
      status: 'SUGGESTION_ONLY',
      note: 'Offline mock returned non-authoritative rough-cut keep segments; M5 EDL approval required.',
      suggestedKeepSegments: [
        { startMs: 0, endMs: Math.min(2500, validated.maxDurationMs) },
      ],
    };
  }
}
