#!/usr/bin/env node
import { createObservedOwnerRuntime, getObservedOwnerRuntimeStartupCleanup } from "../runtime/observed-owner-runtime.js";
import { loadSelectedGenerationContractRegistry } from "../catalog/generation-contract-history-v2.js";
import type { GenerationContractRegistry } from "../domain/generation-contract.js";
import type { GenerationContractRegistryV2 } from "../domain/generation-contract-v2.js";
import { createMcpServer } from "../mcp/server.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { readOwnerStdioMaxBufferBytes } from "./owner-stdio-buffer.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { Readable } from "node:stream";
import {
  createPrivateOwnerAuthProfileFromEnvironment,
  type PrivateOwnerAuthProfile
} from "../auth/private-owner-auth-profile.js";
import { isMainModule } from "./is-main.js";
import { remoteOwnerFailureDiagnostic } from "./failure-diagnostic.js";
import { withOwnerPaidFuse } from "../runtime/owner-paid-fuse.js";
import { handoffPreparedUpdate, isSelfUpdateEnabled } from "../application/mcp-self-update-service.js";
import { runStdioServer } from "./stdio.js";
import { withOmittedAuthArguments } from "./omitted-auth-arguments.js";
import { createOwnerDurableSessionManager } from "../runtime/owner-durable-session-manager.js";
import { createOwnerDurableLiveContextFactory } from "../runtime/owner-durable-live-context-factory.js";
import { OwnerDurableLiveGenerationService } from "../application/owner-durable-live-generation-service.js";
import type { OwnerDurableSessionManager } from "../runtime/owner-durable-session-manager.js";
import { closeOwnerDurableSessionOnTransportEof } from "./owner-durable-stdio-lifecycle.js";
import { loadGenerationContractRegistryV2 } from "../catalog/generation-contract-history-v2.js";
import { loadSelectedDiscoveryCatalog } from "../catalog/selected-discovery-catalog.js";
import { getOwnerImageReferenceCandidateStoreBinding } from "../application/owner-image-reference-request-preparer.js";
import { loadOwnerGrokImageReferenceProfileSetV1 } from "../catalog/owner-grok-image-reference-profile-history.js";
import { isAbsolute } from "node:path";
import { readOwnerTopazAstraFlag, readOwnerTopazAstraOperatorConfiguration } from "../runtime/owner-topaz-astra-stdio-config.js";
import { readOwnerTopazEnhanceFlag, readOwnerTopazEnhanceOperatorConfiguration } from "../runtime/owner-topaz-enhance-stdio-config.js";
import { readOwnerFlux3VideoFlag, readOwnerFlux3VideoOperatorConfiguration } from "../runtime/owner-flux3-video-stdio-config.js";
import { readOwnerGrokV2vFlag, readOwnerGrokV2vOperatorConfiguration } from "../runtime/owner-grok-v2v-stdio-config.js";
import { readOwnerVeoOmniReferenceFlag, readOwnerVeoOmniReferenceOperatorConfiguration } from "../runtime/owner-veo-omni-reference-stdio-config.js";
import { readOwnerKling4Flag, readOwnerKling4OperatorConfiguration } from "../runtime/owner-kling4-stdio-config.js";
import { readOwnerWan27VideoEditFlag, readOwnerWan27VideoEditOperatorConfiguration } from "../runtime/owner-wan27-videoedit-stdio-config.js";
import { readOwnerSeedanceEditorFlag, readOwnerSeedanceEditorOperatorConfiguration } from "../runtime/owner-seedance-editor-stdio-config.js";
import { readOwnerRunwayI2vFlag } from "../runtime/owner-runway-i2v-stdio-config.js";
import { readOwnerGrokI2vFlag, readOwnerGrokI2vOperatorConfiguration } from "../runtime/owner-grok-i2v-stdio-config.js";
import { readOwnerWan25T2vFlag } from "../runtime/owner-wan25-t2v-stdio-config.js";
import { readOwnerHiggsfieldDopFlag, readOwnerHiggsfieldDopOperatorConfiguration } from "../runtime/owner-higgsfield-dop-stdio-config.js";
import { readOwnerHailuoInitialFlag, readOwnerHailuoInitialOperatorConfiguration } from "../runtime/owner-hailuo-initial-stdio-config.js";
import { readOwnerHappyHorseFlag, readOwnerHappyHorseOperatorConfiguration } from "../runtime/owner-happy-horse-stdio-config.js";
import { readOwnerWan27I2vFlag, readOwnerWan27I2vOperatorConfiguration } from "../runtime/owner-wan27-i2v-stdio-config.js";
import {readOwnerKlingMediaFlag,readOwnerKlingMediaOperatorConfiguration} from "../runtime/owner-kling-media-stdio-config.js";
import {readOwnerSwitchxVideoOperatorConfiguration} from "../runtime/owner-switchx-video-stdio-config.js";
import { readOwnerActTwoFlag, readOwnerActTwoOperatorConfiguration } from "../runtime/owner-acttwo-stdio-config.js";
import { readOwnerHeygen4OperatorConfiguration } from "../runtime/owner-heygen4-stdio-config.js";
import { readOwnerHailuo02I2vFlag } from "../runtime/owner-hailuo02-i2v-stdio-config.js";
import { isReviewedMediaFlagEnabled, resolveReviewedMediaBinaryPath } from "../runtime/reviewed-media-profile.js";

const OWNER_IMAGE_REFERENCE_REGISTRY_VERSION =
  "sha256-0e5b7a6ab56a4fc5103c025690293297b49258c1c876d7a0a663ff7959099d39.json";

const DISABLED_FLAG_VALUES = new Set(["", "0"]);
const CONTRACT_VERSION_PATTERN = /^sha256-[a-f0-9]{64}\.json$/u;
const CONTRACT_SCHEMA_VERSIONS = new Set(["1.0.0", "2.0.0"]);

function readOwnerFlag(name: string): boolean {
  const value = process.env[name];
  if (value === undefined) return isReviewedMediaFlagEnabled(name, value, process.env);
  if (DISABLED_FLAG_VALUES.has(value)) return false;
  if (value === "1") return true;
  throw new Error(`Invalid ${name} configuration.`);
}

function reviewedMediaFlagValue(name: string): string | undefined {
  const value = process.env[name];
  return value === undefined && isReviewedMediaFlagEnabled(name, value, process.env) ? "1" : value;
}

/** Strict default-off gate for the local Clarity paid generation composition. */
export function readOwnerClarityUpscaleFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_CLARITY_UPSCALE configuration.");
}

/** GET-only recovery reader opt-in; disabled by default. */
export function readOwnerExistingVideoRecoveryFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_EXISTING_VIDEO_RECOVERY configuration.");
}

/** Strict default-off flag for the existing-media HeyGen 4 composition. */
export function readOwnerHeygen4Flag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_HEYGEN4 configuration.");
}

/** Strict default-off gate for the local Magnific paid-generation composition. */
export function readOwnerMagnificUpscaleFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_MAGNIFIC_UPSCALE configuration.");
}

/** Strict default-off gate for the local reviewed Luma T2V contract tools. */
export function readOwnerLumaT2vFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_LUMA_T2V configuration.");
}

/** Strict default-off gate for the local sealed Hailuo-01 T2V profile. */
export function readOwnerHailuo01T2vFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_HAILUO01_T2V configuration.");
}

/** Strict default-off gate for the local sealed Hailuo-01 Director T2V profile. */
export function readOwnerHailuo01DirectorT2vFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_HAILUO01_DIRECTOR_T2V configuration.");
}

/** Strict default-off gate for the local sealed Hailuo-2.3 T2V profile. */
export function readOwnerHailuo23T2vFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_HAILUO23_T2V configuration.");
}

/** Strict default-off gate for local owner Video2Audio upload/generation/recovery tools. */
export function readOwnerVideo2AudioFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_VIDEO2AUDIO configuration.");
}

/** Strict default-off gate for the local Kontext image-reference generation composition. */
export function readOwnerKontextImageReferencesFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_KONTEXT_IMAGE_REFERENCES configuration.");
}

/** Strict default-off gate for the local WAN image-reference generation composition. */
export function readOwnerWanImageReferencesFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_WAN_IMAGE_REFERENCES configuration.");
}

/** Strict default-off gate for the local Banana/GPT Image paid composition. */
export function readOwnerStandardImageReferencesFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_STANDARD_IMAGE_REFERENCES configuration.");
}

/** Strict default-off gate for reading image files from operator-approved local folders. */
export function readOwnerLocalImageFilesFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_LOCAL_IMAGE_FILES configuration.");
}

/** Parse trusted local roots from operator configuration, never from tool arguments. */
export function readOwnerLocalImageRoots(value: string | undefined): readonly string[] {
  if (value === undefined || value.length === 0 || value.length > 16_384) {
    throw new Error("Invalid SYNTX_LOCAL_IMAGE_ROOTS configuration.");
  }
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { throw new Error("Invalid SYNTX_LOCAL_IMAGE_ROOTS configuration."); }
  if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > 16 ||
      parsed.some((path) => typeof path !== "string" || !isAbsolute(path) || path.includes("\0") || path === "/" || path.endsWith("/.."))) {
    throw new Error("Invalid SYNTX_LOCAL_IMAGE_ROOTS configuration.");
  }
  return Object.freeze([...new Set(parsed as string[])]);
}

/** Strict default-off gate for the local Runway Frames paid image composition. */
export function readOwnerRunwayImageReferencesFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_RUNWAY_IMAGE_REFERENCES configuration.");
}

/** Strict default-off gate for the local Seedream image-reference composition. */
export function readOwnerSeedreamImageReferencesFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_SEEDREAM_IMAGE_REFERENCES configuration.");
}

/** Strict default-off gate for the local Seedream Editor image-reference composition. */
export function readOwnerSeedreamEditorImageReferencesFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_SEEDREAM_EDITOR_IMAGE_REFERENCES configuration.");
}

/** Strict default-off gate for the pinned private WAN T2V generation composition. */
export function readOwnerWanT2vVideosFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_WAN_T2V_VIDEOS configuration.");
}

/** Strict default-off gate for the exact owner WAN 3.0 First/Last Frame profile. */
export function readOwnerWan30FirstLastVideosFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_WAN30_FIRST_LAST_VIDEOS configuration.");
}

/** Strict default-off gate for the exact owner WAN 3.0 Reference profile. */
export function readOwnerWan30ReferenceVideosFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_WAN30_REFERENCE_VIDEOS configuration.");
}

/** Strict default-off gate for the exact owner WAN 3.0 Omni image profile. */
export function readOwnerWan30OmniVideosFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_WAN30_OMNI_VIDEOS configuration.");
}

/** Strict default-off gate for the exact owner WAN 3.0 Edit MP4 profile. */
export function readOwnerWan30EditVideosFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_WAN30_EDIT_VIDEOS configuration.");
}

/** Trusted absolute local ffprobe path; it is mandatory only for the opted-in Edit upload tool. */
export function readOwnerWan30EditOperatorConfiguration(enabled: boolean, ffprobePath: string | undefined): Readonly<{ ffprobePath: string }> | undefined {
  if (!enabled) return undefined;
  if (typeof ffprobePath !== "string" || ffprobePath.length === 0 || !isAbsolute(ffprobePath) || ffprobePath.includes("\0")) {
    throw new Error("Invalid SYNTX_OWNER_WAN30_EDIT_FFPROBE_PATH configuration.");
  }
  return Object.freeze({ ffprobePath });
}

/** Strict default-off gate for the pinned private ElevenLabs TTS generation composition. */
export function readOwnerElevenLabsTtsFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_ELEVENLABS_TTS configuration.");
}

/** Strict default-off gate for private ElevenLabs STS tools. */
export function readOwnerElevenLabsStsFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_ELEVENLABS_STS configuration.");
}

/** Trusted local STS operator settings; both values are mandatory when enabled. */
export function readOwnerElevenLabsStsOperatorConfiguration(enabled: boolean, ffprobePath: string | undefined,
  destination: string | undefined, ffmpegPath?: string): Readonly<{ ffprobePath: string; destination: "uploaded" | "hidden"; ffmpegPath?:string }> | undefined {
  if (!enabled) return undefined;
  if (typeof ffprobePath !== "string" || ffprobePath.length === 0 || !isAbsolute(ffprobePath) ||
      (destination !== "uploaded" && destination !== "hidden") || (ffmpegPath!==undefined && (!isAbsolute(ffmpegPath) || ffmpegPath!==ffmpegPath.trim() || /[\u0000-\u001f\u007f]/u.test(ffmpegPath)))) {
    throw new Error("Invalid SYNTX_OWNER_ELEVENLABS_STS operator configuration.");
  }
  return Object.freeze({ ffprobePath, destination, ...(ffmpegPath===undefined?{}:{ffmpegPath}) });
}

/** Strict default-off gate for the pinned private Suno generation composition. */
export function readOwnerSunoGenerationFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_SUNO_GENERATION configuration.");
}

/** Strict default-off gate for the local Flux image-reference composition. */
export function readOwnerFluxImageReferencesFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_FLUX_IMAGE_REFERENCES configuration.");
}

/** Strict default-off gate for the local Ideogram image-reference generation composition. */
export function readOwnerIdeogramImageReferencesFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_IDEOGRAM_IMAGE_REFERENCES configuration.");
}

/** Strict default-off gate for the local full-four Grok T2I generation composition. */
export function readOwnerGrokT2iImageReferencesFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_GROK_T2I_IMAGE_REFERENCES configuration.");
}

/** Strict default-off gate for the local Uni image-reference generation composition. */
export function readOwnerUniImageReferencesFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_UNI_IMAGE_REFERENCES configuration.");
}

/** Strict default-off gate for the local Soul image-reference generation composition. */
export function readOwnerSoulImageReferencesFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_SOUL_IMAGE_REFERENCES configuration.");
}

/** Strict default-off gate for the local source-shaped WAN T2I generation tools. */
export function readOwnerWanT2iImageFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_WAN_T2I_IMAGE configuration.");
}

/** Strict default-off gate for the local owner WAN 2.7 R2V reference tools. */
export function readOwnerWan27R2vFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_WAN27_R2V configuration.");
}

/** Strict default-off gate for the local owner WAN 2.6 I2V composition. */
export function readOwnerWan26I2vFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_WAN26_I2V configuration.");
}

/** Strict default-off gate for the local owner WAN 2.6 R2V generation composition. */
export function readOwnerWan26R2vFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_WAN26_R2V configuration.");
}

/** Trusted absolute local media tools; both are required only when WAN 2.6 R2V is enabled. */
export function readOwnerWan26R2vOperatorConfiguration(
  enabled: boolean,
  ffprobePath: string | undefined,
  ffmpegPath: string | undefined
): Readonly<{ ffprobePath: string; ffmpegPath: string }> | undefined {
  if (!enabled) return undefined;
  if (typeof ffprobePath !== "string" || ffprobePath.length === 0 || !isAbsolute(ffprobePath) || ffprobePath.includes("\0") ||
      typeof ffmpegPath !== "string" || ffmpegPath.length === 0 || !isAbsolute(ffmpegPath) || ffmpegPath.includes("\0")) {
    throw new Error("Invalid SYNTX_OWNER_WAN26_R2V operator configuration.");
  }
  return Object.freeze({ ffprobePath, ffmpegPath });
}

/** Strict default-off gate for the local image-only WAN 2.5 I2V preview tools. */
export function readOwnerWan25I2vPreviewFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_WAN25_I2V_PREVIEW configuration.");
}

/** Trusted absolute local ffprobe path; it is required only for the opted-in WAN26 audio probe. */
export function readOwnerWan26I2vOperatorConfiguration(
  enabled: boolean,
  ffprobePath: string | undefined
): Readonly<{ ffprobePath: string }> | undefined {
  if (!enabled) return undefined;
  if (typeof ffprobePath !== "string" || ffprobePath.length === 0 || !isAbsolute(ffprobePath) || ffprobePath.includes("\0")) {
    throw new Error("Invalid SYNTX_OWNER_WAN26_I2V_FFPROBE_PATH configuration.");
  }
  return Object.freeze({ ffprobePath });
}

/** Strict default-off gate for the owner Kling Keyframes input and generation tools. */
export function readOwnerKlingKeyframesFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_KLING_KEYFRAMES configuration.");
}

/** Strict default-off gate for Kling Motion Control owner tools. */
export function readOwnerKlingMotionControlFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_KLING_MOTION_CONTROL configuration.");
}

function readOwnerKlingMotionControlFfprobePath(enabled: boolean, value: string | undefined): string | undefined {
  if (!enabled) return undefined;
  if (typeof value !== "string" || value.length === 0 || !isAbsolute(value) || value.includes("\0")) {
    throw new Error("Invalid SYNTX_OWNER_KLING_MOTION_CONTROL_FFPROBE_PATH configuration.");
  }
  return value;
}

/** Trusted local media tools; absolute paths are mandatory when WAN 2.7 R2V is enabled. */
export function readOwnerWan27R2vOperatorConfiguration(enabled: boolean, ffprobePath: string | undefined,
  ffmpegPath: string | undefined): Readonly<{ ffprobePath: string; ffmpegPath: string }> | undefined {
  if (!enabled) return undefined;
  if (typeof ffprobePath !== "string" || ffprobePath.length === 0 || !isAbsolute(ffprobePath) ||
      typeof ffmpegPath !== "string" || ffmpegPath.length === 0 || !isAbsolute(ffmpegPath)) {
    throw new Error("Invalid SYNTX_OWNER_WAN27_R2V operator configuration.");
  }
  return Object.freeze({ ffprobePath, ffmpegPath });
}

/** Strict default-off gate for the local Banana Inpaint upload/generation composition. */
export function readOwnerBananaInpaintImageReferencesFlag(value: string | undefined): boolean {
  if (value === undefined || value === "" || value === "0") return false;
  if (value === "1") return true;
  throw new Error("Invalid SYNTX_OWNER_BANANA_INPAINT_IMAGE_REFERENCES configuration.");
}

function readOwnerSoulCatalogShapeMaxItems(enabled: boolean): 20 | 128 {
  const value = process.env.SYNTX_OWNER_SOUL_CATALOG_SHAPE_MAX_ITEMS;
  if (value === undefined) return 20;
  if (!enabled) throw new Error("SYNTX_OWNER_SOUL_CATALOG_SHAPE_MAX_ITEMS requires SYNTX_OWNER_SOUL_CATALOG_SHAPE=1.");
  if (value !== "128") throw new Error("SYNTX_OWNER_SOUL_CATALOG_SHAPE_MAX_ITEMS must be exactly 128.");
  return 128;
}

export async function runObservedOwnerStdioServer(input: Readable = process.stdin): Promise<void> {
  if (await handoffPreparedUpdate()) return;
  if (process.env.SYNTX_SELF_UPDATE !== undefined && process.env.SYNTX_SELF_UPDATE !== "" && process.env.SYNTX_SELF_UPDATE !== "0" && process.env.SYNTX_SELF_UPDATE !== "1") {
    throw new Error("Invalid SYNTX_SELF_UPDATE configuration.");
  }
  // "" or "0" (a plausible way to write "disabled" in a client config) are
  // treated as not set, same as undefined; anything else invalid fails the
  // whole server loudly rather than silently misconfiguring one tool.
  const ownerContractMediaEnabled = readOwnerFlag("SYNTX_OWNER_GENERATE_CONTRACT_MEDIA");
  const ownerDurableGenerationEnabled = readOwnerFlag("SYNTX_OWNER_DURABLE_GENERATION");
  const ownerImageReferencesEnabled = readOwnerFlag("SYNTX_OWNER_IMAGE_REFERENCES");
  const ownerGrokImageReferencesEnabled = readOwnerFlag("SYNTX_OWNER_GROK_IMAGE_REFERENCES");
  const ownerGrokT2iImageReferencesEnabled = readOwnerGrokT2iImageReferencesFlag(
    reviewedMediaFlagValue("SYNTX_OWNER_GROK_T2I_IMAGE_REFERENCES")
  );
  const ownerUniImageReferencesEnabled = readOwnerUniImageReferencesFlag(reviewedMediaFlagValue("SYNTX_OWNER_UNI_IMAGE_REFERENCES"));
  const ownerClarityUpscaleEnabled = readOwnerClarityUpscaleFlag(reviewedMediaFlagValue("SYNTX_OWNER_CLARITY_UPSCALE"));
  const ownerMagnificUpscaleEnabled = readOwnerMagnificUpscaleFlag(reviewedMediaFlagValue("SYNTX_OWNER_MAGNIFIC_UPSCALE"));
  const ownerKontextImageReferencesEnabled = readOwnerKontextImageReferencesFlag(
    reviewedMediaFlagValue("SYNTX_OWNER_KONTEXT_IMAGE_REFERENCES")
  );
  const ownerWanImageReferencesEnabled = readOwnerWanImageReferencesFlag(
    reviewedMediaFlagValue("SYNTX_OWNER_WAN_IMAGE_REFERENCES")
  );
  const ownerStandardImageReferencesEnabled = readOwnerStandardImageReferencesFlag(
    reviewedMediaFlagValue("SYNTX_OWNER_STANDARD_IMAGE_REFERENCES")
  );
  const ownerLocalImageFilesEnabled = readOwnerLocalImageFilesFlag(process.env.SYNTX_OWNER_LOCAL_IMAGE_FILES);
  const ownerLocalImageRoots = ownerLocalImageFilesEnabled ? readOwnerLocalImageRoots(process.env.SYNTX_LOCAL_IMAGE_ROOTS) : undefined;
  const ownerLocalImageFfmpegPath = ownerLocalImageFilesEnabled
    ? resolveReviewedMediaBinaryPath(undefined, process.env.SYNTX_MEDIA_FFMPEG_PATH)
    : undefined;
  const localImageFileTransport = ownerLocalImageFilesEnabled ? { ownerLocalImageFileTransport: "stdio" as const } : {};
  const ownerRunwayImageReferencesEnabled = readOwnerRunwayImageReferencesFlag(
    reviewedMediaFlagValue("SYNTX_OWNER_RUNWAY_IMAGE_REFERENCES")
  );
  const ownerSeedreamImageReferencesEnabled = readOwnerSeedreamImageReferencesFlag(
    reviewedMediaFlagValue("SYNTX_OWNER_SEEDREAM_IMAGE_REFERENCES")
  );
  const ownerSeedreamEditorImageReferencesEnabled = readOwnerSeedreamEditorImageReferencesFlag(
    reviewedMediaFlagValue("SYNTX_OWNER_SEEDREAM_EDITOR_IMAGE_REFERENCES")
  );
  const ownerWanT2vVideosEnabled = readOwnerWanT2vVideosFlag(reviewedMediaFlagValue("SYNTX_OWNER_WAN_T2V_VIDEOS"));
  const ownerWanT2vAudioFfprobePath = ownerWanT2vVideosEnabled
    ? resolveReviewedMediaBinaryPath(process.env.SYNTX_OWNER_WAN_T2V_FFPROBE_PATH, process.env.SYNTX_MEDIA_FFPROBE_PATH) : undefined;
  if (ownerWanT2vAudioFfprobePath !== undefined && (!isAbsolute(ownerWanT2vAudioFfprobePath) ||
      ownerWanT2vAudioFfprobePath.trim() !== ownerWanT2vAudioFfprobePath || /[\u0000-\u001f]/u.test(ownerWanT2vAudioFfprobePath))) {
    throw new Error("Invalid WAN T2V audio ffprobe configuration.");
  }
  const ownerWan30FirstLastVideosEnabled = readOwnerWan30FirstLastVideosFlag(reviewedMediaFlagValue("SYNTX_OWNER_WAN30_FIRST_LAST_VIDEOS"));
  const ownerWan30ReferenceVideosEnabled = readOwnerWan30ReferenceVideosFlag(reviewedMediaFlagValue("SYNTX_OWNER_WAN30_REFERENCE_VIDEOS"));
  const ownerWan30OmniVideosEnabled = readOwnerWan30OmniVideosFlag(reviewedMediaFlagValue("SYNTX_OWNER_WAN30_OMNI_VIDEOS"));
  const ownerWan30EditVideosEnabled = readOwnerWan30EditVideosFlag(reviewedMediaFlagValue("SYNTX_OWNER_WAN30_EDIT_VIDEOS"));
  const ownerWan30EditOperatorConfiguration = readOwnerWan30EditOperatorConfiguration(
    ownerWan30EditVideosEnabled, resolveReviewedMediaBinaryPath(process.env.SYNTX_OWNER_WAN30_EDIT_FFPROBE_PATH, process.env.SYNTX_MEDIA_FFPROBE_PATH)
  );
  const ownerElevenLabsTtsEnabled = readOwnerElevenLabsTtsFlag(reviewedMediaFlagValue("SYNTX_OWNER_ELEVENLABS_TTS"));
  const ownerElevenLabsDialogueEnabled = readOwnerFlag("SYNTX_OWNER_ELEVENLABS_DIALOGUE");
  const ownerElevenLabsStsEnabled = readOwnerElevenLabsStsFlag(reviewedMediaFlagValue("SYNTX_OWNER_ELEVENLABS_STS"));
  const ownerElevenLabsStsOperatorConfiguration = readOwnerElevenLabsStsOperatorConfiguration(
    ownerElevenLabsStsEnabled,
    resolveReviewedMediaBinaryPath(process.env.SYNTX_OWNER_ELEVENLABS_STS_FFPROBE_PATH, process.env.SYNTX_MEDIA_FFPROBE_PATH),
    process.env.SYNTX_OWNER_ELEVENLABS_STS_UPLOAD_DESTINATION,
    resolveReviewedMediaBinaryPath(process.env.SYNTX_OWNER_ELEVENLABS_STS_FFMPEG_PATH,process.env.SYNTX_MEDIA_FFMPEG_PATH)
  );
  const ownerSunoGenerationEnabled = readOwnerSunoGenerationFlag(reviewedMediaFlagValue("SYNTX_OWNER_SUNO_GENERATION"));
  const ownerSunoFfprobePath = ownerSunoGenerationEnabled
    ? resolveReviewedMediaBinaryPath(process.env.SYNTX_OWNER_SUNO_FFPROBE_PATH, process.env.SYNTX_MEDIA_FFPROBE_PATH) : undefined;
  const ownerTopazAstraEnabled = readOwnerTopazAstraFlag(reviewedMediaFlagValue("SYNTX_OWNER_TOPAZ_ASTRA"));
  const ownerTopazAstraOperatorConfiguration = readOwnerTopazAstraOperatorConfiguration(
    ownerTopazAstraEnabled,
    resolveReviewedMediaBinaryPath(process.env.SYNTX_OWNER_TOPAZ_ASTRA_FFPROBE_PATH, process.env.SYNTX_MEDIA_FFPROBE_PATH),
    process.env.SYNTX_OWNER_TOPAZ_ASTRA_UPLOAD_DESTINATION
  );
  const ownerTopazEnhanceEnabled = readOwnerTopazEnhanceFlag(reviewedMediaFlagValue("SYNTX_OWNER_TOPAZ_ENHANCE"));
  const ownerTopazEnhanceOperatorConfiguration = readOwnerTopazEnhanceOperatorConfiguration(
    ownerTopazEnhanceEnabled,
    resolveReviewedMediaBinaryPath(process.env.SYNTX_OWNER_TOPAZ_ENHANCE_FFPROBE_PATH, process.env.SYNTX_MEDIA_FFPROBE_PATH),
    process.env.SYNTX_OWNER_TOPAZ_ENHANCE_UPLOAD_DESTINATION
  );
  const ownerFlux3VideosEnabled = readOwnerFlux3VideoFlag(reviewedMediaFlagValue("SYNTX_OWNER_FLUX3_VIDEOS"));
  const ownerFlux3VideoOperatorConfiguration = readOwnerFlux3VideoOperatorConfiguration(
    ownerFlux3VideosEnabled,
    resolveReviewedMediaBinaryPath(process.env.SYNTX_OWNER_FLUX3_FFPROBE_PATH, process.env.SYNTX_MEDIA_FFPROBE_PATH),
    process.env.SYNTX_OWNER_FLUX3_UPLOAD_DESTINATION
  );
  const ownerGrokV2vEnabled = readOwnerGrokV2vFlag(reviewedMediaFlagValue("SYNTX_OWNER_GROK_V2V"));
  const ownerGrokV2vOperatorConfiguration = readOwnerGrokV2vOperatorConfiguration(
    ownerGrokV2vEnabled,
    resolveReviewedMediaBinaryPath(process.env.SYNTX_OWNER_GROK_V2V_FFPROBE_PATH, process.env.SYNTX_MEDIA_FFPROBE_PATH),
    process.env.SYNTX_OWNER_GROK_V2V_UPLOAD_DESTINATION
  );
  const ownerLumaT2vEnabled = readOwnerLumaT2vFlag(reviewedMediaFlagValue("SYNTX_OWNER_LUMA_T2V"));
  const ownerHailuo01T2vEnabled = readOwnerHailuo01T2vFlag(reviewedMediaFlagValue("SYNTX_OWNER_HAILUO01_T2V"));
  const ownerExpandedT2vEnabled = readOwnerFlag("SYNTX_OWNER_EXPANDED_T2V");
  const ownerHailuo01DirectorT2vEnabled = readOwnerHailuo01DirectorT2vFlag(reviewedMediaFlagValue("SYNTX_OWNER_HAILUO01_DIRECTOR_T2V"));
  const ownerHailuo23T2vEnabled = readOwnerHailuo23T2vFlag(reviewedMediaFlagValue("SYNTX_OWNER_HAILUO23_T2V"));
  const ownerHailuo02T2vEnabled = readOwnerFlag("SYNTX_OWNER_HAILUO02_T2V");
  const ownerSeedance20T2vEnabled = readOwnerFlag("SYNTX_OWNER_SEEDANCE20_T2V");
  const ownerSeedance25T2vEnabled = readOwnerFlag("SYNTX_OWNER_SEEDANCE25_T2V");
  const ownerKlingT2vEnabled = readOwnerFlag("SYNTX_OWNER_KLING_T2V");
  const ownerKlingI2vEnabled = readOwnerFlag("SYNTX_OWNER_KLING_I2V");
  const ownerKlingKeyframesEnabled = readOwnerKlingKeyframesFlag(reviewedMediaFlagValue("SYNTX_OWNER_KLING_KEYFRAMES"));
  const ownerKlingMotionControlEnabled = readOwnerKlingMotionControlFlag(reviewedMediaFlagValue("SYNTX_OWNER_KLING_MOTION_CONTROL"));
  const ownerKlingMotionControlFfprobePath = readOwnerKlingMotionControlFfprobePath(
    ownerKlingMotionControlEnabled, resolveReviewedMediaBinaryPath(process.env.SYNTX_OWNER_KLING_MOTION_CONTROL_FFPROBE_PATH, process.env.SYNTX_MEDIA_FFPROBE_PATH)
  );
  const ownerHailuo02I2vEnabled = readOwnerHailuo02I2vFlag(reviewedMediaFlagValue("SYNTX_OWNER_HAILUO02_I2V"));
  const ownerVeoT2vEnabled = readOwnerFlag("SYNTX_OWNER_VEO_T2V");
  const ownerVeoOmniT2vEnabled = readOwnerFlag("SYNTX_OWNER_VEO_OMNI_T2V");
  const ownerVeoOmniReferencesEnabled = readOwnerVeoOmniReferenceFlag(reviewedMediaFlagValue("SYNTX_OWNER_VEO_OMNI_REFERENCES"));
  const ownerVeoOmniReferencesOperator = readOwnerVeoOmniReferenceOperatorConfiguration(ownerVeoOmniReferencesEnabled,
    resolveReviewedMediaBinaryPath(process.env.SYNTX_OWNER_VEO_OMNI_REFERENCES_FFPROBE_PATH, process.env.SYNTX_MEDIA_FFPROBE_PATH), process.env.SYNTX_OWNER_VEO_OMNI_REFERENCES_MAX_FILE_BYTES);
  const ownerKling4Enabled = readOwnerKling4Flag(reviewedMediaFlagValue("SYNTX_OWNER_KLING4"));
  const ownerWan27VideoEditEnabled = readOwnerWan27VideoEditFlag(reviewedMediaFlagValue("SYNTX_OWNER_WAN27_VIDEOEDIT"));
  const ownerWan27VideoEditOperator = readOwnerWan27VideoEditOperatorConfiguration(ownerWan27VideoEditEnabled,
    resolveReviewedMediaBinaryPath(process.env.SYNTX_OWNER_WAN27_VIDEOEDIT_FFPROBE_PATH, process.env.SYNTX_MEDIA_FFPROBE_PATH), process.env.SYNTX_OWNER_WAN27_VIDEOEDIT_MAX_VIDEO_FILE_BYTES);
  const ownerSeedanceEditorEnabled = readOwnerSeedanceEditorFlag(reviewedMediaFlagValue("SYNTX_OWNER_SEEDANCE_EDITOR"));
  const ownerSeedanceEditorOperator = readOwnerSeedanceEditorOperatorConfiguration(ownerSeedanceEditorEnabled,
    resolveReviewedMediaBinaryPath(process.env.SYNTX_OWNER_SEEDANCE_EDITOR_FFPROBE_PATH, process.env.SYNTX_MEDIA_FFPROBE_PATH), process.env.SYNTX_OWNER_SEEDANCE_EDITOR_MAX_VIDEO_FILE_BYTES);
  const ownerRunwayI2vEnabled = readOwnerRunwayI2vFlag(reviewedMediaFlagValue("SYNTX_OWNER_RUNWAY_I2V"));
  const ownerGrokI2vEnabled = readOwnerGrokI2vFlag(reviewedMediaFlagValue("SYNTX_OWNER_GROK_I2V"));
  const ownerGrokI2vOperator = readOwnerGrokI2vOperatorConfiguration(ownerGrokI2vEnabled,
    process.env.SYNTX_OWNER_GROK_I2V_UPLOAD_DESTINATION);
  const ownerWan25T2vEnabled = readOwnerWan25T2vFlag(reviewedMediaFlagValue("SYNTX_OWNER_WAN25_T2V_PREVIEW"));
  const ownerHiggsfieldDopEnabled = readOwnerHiggsfieldDopFlag(reviewedMediaFlagValue("SYNTX_OWNER_HIGGSFIELD_DOP"));
  const ownerHiggsfieldDopOperator = readOwnerHiggsfieldDopOperatorConfiguration(ownerHiggsfieldDopEnabled,process.env.SYNTX_OWNER_HIGGSFIELD_DOP_UPLOAD_DESTINATION);
  const ownerHailuoInitialEnabled = readOwnerHailuoInitialFlag(reviewedMediaFlagValue("SYNTX_OWNER_HAILUO_INITIAL"));
  const ownerHailuoInitialOperator = readOwnerHailuoInitialOperatorConfiguration(ownerHailuoInitialEnabled,process.env.SYNTX_OWNER_HAILUO_INITIAL_UPLOAD_DESTINATION);
  const ownerHappyHorseEnabled = readOwnerHappyHorseFlag(reviewedMediaFlagValue("SYNTX_OWNER_HAPPY_HORSE"));
  const ownerHappyHorseOperator = readOwnerHappyHorseOperatorConfiguration(ownerHappyHorseEnabled,
    process.env.SYNTX_OWNER_HAPPY_HORSE_UPLOAD_DESTINATION,resolveReviewedMediaBinaryPath(process.env.SYNTX_OWNER_HAPPY_HORSE_FFPROBE_PATH, process.env.SYNTX_MEDIA_FFPROBE_PATH));
  const ownerWan27I2vEnabled = readOwnerWan27I2vFlag(reviewedMediaFlagValue("SYNTX_OWNER_WAN27_I2V"));
  const ownerWan27I2vOperator = readOwnerWan27I2vOperatorConfiguration(ownerWan27I2vEnabled,process.env.SYNTX_OWNER_WAN27_I2V_UPLOAD_DESTINATION);
  const ownerKlingMediaEnabled=readOwnerKlingMediaFlag(reviewedMediaFlagValue("SYNTX_OWNER_KLING_MEDIA"));
  const ownerKlingMediaOperator=readOwnerKlingMediaOperatorConfiguration(ownerKlingMediaEnabled,
    process.env.SYNTX_OWNER_KLING_MEDIA_UPLOAD_DESTINATION,resolveReviewedMediaBinaryPath(process.env.SYNTX_OWNER_KLING_MEDIA_FFPROBE_PATH, process.env.SYNTX_MEDIA_FFPROBE_PATH));
  const ownerSwitchxVideoEnabled=readOwnerFlag("SYNTX_OWNER_SWITCHX_VIDEO");
  const ownerSwitchxVideoOperator=readOwnerSwitchxVideoOperatorConfiguration(ownerSwitchxVideoEnabled,
    process.env.SYNTX_OWNER_SWITCHX_VIDEO_UPLOAD_DESTINATION,resolveReviewedMediaBinaryPath(process.env.SYNTX_OWNER_SWITCHX_VIDEO_FFPROBE_PATH, process.env.SYNTX_MEDIA_FFPROBE_PATH),
    resolveReviewedMediaBinaryPath(process.env.SYNTX_OWNER_SWITCHX_VIDEO_FFMPEG_PATH,process.env.SYNTX_MEDIA_FFMPEG_PATH));
  const ownerActTwoEnabled = readOwnerActTwoFlag(reviewedMediaFlagValue("SYNTX_OWNER_ACTTWO"));
  const ownerActTwoOperator = readOwnerActTwoOperatorConfiguration(ownerActTwoEnabled,
    process.env.SYNTX_OWNER_ACTTWO_UPLOAD_DESTINATION, resolveReviewedMediaBinaryPath(process.env.SYNTX_OWNER_ACTTWO_FFPROBE_PATH, process.env.SYNTX_MEDIA_FFPROBE_PATH));
  const ownerHeygen4Enabled = readOwnerHeygen4Flag(reviewedMediaFlagValue("SYNTX_OWNER_HEYGEN4"));
  const ownerHeygen4Operator = readOwnerHeygen4OperatorConfiguration(ownerHeygen4Enabled, resolveReviewedMediaBinaryPath(process.env.SYNTX_OWNER_HEYGEN4_FFPROBE_PATH, process.env.SYNTX_MEDIA_FFPROBE_PATH));
  const ownerExistingVideoRecoveryEnabled = readOwnerExistingVideoRecoveryFlag(reviewedMediaFlagValue("SYNTX_OWNER_EXISTING_VIDEO_RECOVERY"));
  const ownerKling4Operator = readOwnerKling4OperatorConfiguration(ownerKling4Enabled,
    resolveReviewedMediaBinaryPath(process.env.SYNTX_OWNER_KLING4_FFPROBE_PATH, process.env.SYNTX_MEDIA_FFPROBE_PATH), process.env.SYNTX_OWNER_KLING4_MAX_VIDEO_FILE_BYTES);
  const ownerGrokT2vEnabled = readOwnerFlag("SYNTX_OWNER_GROK_T2V");
  const ownerHailuoLiveT2vEnabled = readOwnerFlag("SYNTX_OWNER_HAILUO_LIVE_T2V");
  const ownerVideo2AudioEnabled = readOwnerVideo2AudioFlag(reviewedMediaFlagValue("SYNTX_OWNER_VIDEO2AUDIO"));
  const ownerCurrentVideoReferencesEnabled=readOwnerFlag("SYNTX_OWNER_CURRENT_VIDEO_REFERENCES");
  const ownerCurrentVideoFfprobePath=ownerCurrentVideoReferencesEnabled?resolveReviewedMediaBinaryPath(process.env.SYNTX_OWNER_CURRENT_VIDEO_FFPROBE_PATH,process.env.SYNTX_MEDIA_FFPROBE_PATH):undefined;
  const ownerCurrentVideoFfmpegPath=ownerCurrentVideoReferencesEnabled?resolveReviewedMediaBinaryPath(process.env.SYNTX_OWNER_CURRENT_VIDEO_FFMPEG_PATH,process.env.SYNTX_MEDIA_FFMPEG_PATH):undefined;
  const ownerVideo2AudioFfprobePath = ownerVideo2AudioEnabled ? resolveReviewedMediaBinaryPath(process.env.SYNTX_OWNER_VIDEO2AUDIO_FFPROBE_PATH,process.env.SYNTX_MEDIA_FFPROBE_PATH) : undefined;
  const ownerFluxImageReferencesEnabled = readOwnerFluxImageReferencesFlag(
    reviewedMediaFlagValue("SYNTX_OWNER_FLUX_IMAGE_REFERENCES")
  );
  const ownerIdeogramImageReferencesEnabled = readOwnerIdeogramImageReferencesFlag(
    reviewedMediaFlagValue("SYNTX_OWNER_IDEOGRAM_IMAGE_REFERENCES")
  );
  const ownerSoulCatalogShapeEnabled = readOwnerFlag("SYNTX_OWNER_SOUL_CATALOG_SHAPE");
  const ownerSoulCatalogShapeMaxItems = readOwnerSoulCatalogShapeMaxItems(ownerSoulCatalogShapeEnabled);
  const ownerSoulStyleOptionsEnabled = readOwnerFlag("SYNTX_OWNER_SOUL_STYLE_OPTIONS");
  const ownerSoulImageReferencesEnabled = readOwnerSoulImageReferencesFlag(reviewedMediaFlagValue("SYNTX_OWNER_SOUL_IMAGE_REFERENCES"));
  const ownerWanT2iImageEnabled = readOwnerWanT2iImageFlag(reviewedMediaFlagValue("SYNTX_OWNER_WAN_T2I_IMAGE"));
  const ownerBananaInpaintImageReferencesEnabled = readOwnerBananaInpaintImageReferencesFlag(
    reviewedMediaFlagValue("SYNTX_OWNER_BANANA_INPAINT_IMAGE_REFERENCES")
  );
  const ownerWan27R2vEnabled = readOwnerWan27R2vFlag(reviewedMediaFlagValue("SYNTX_OWNER_WAN27_R2V"));
  const ownerWan27R2vOperatorConfiguration = readOwnerWan27R2vOperatorConfiguration(
    ownerWan27R2vEnabled,
    resolveReviewedMediaBinaryPath(process.env.SYNTX_OWNER_WAN27_R2V_FFPROBE_PATH, process.env.SYNTX_MEDIA_FFPROBE_PATH),
    resolveReviewedMediaBinaryPath(process.env.SYNTX_OWNER_WAN27_R2V_FFMPEG_PATH, process.env.SYNTX_MEDIA_FFMPEG_PATH)
  );
  const ownerWan26I2vEnabled = readOwnerWan26I2vFlag(reviewedMediaFlagValue("SYNTX_OWNER_WAN26_I2V"));
  const ownerWan26I2vOperatorConfiguration = readOwnerWan26I2vOperatorConfiguration(
    ownerWan26I2vEnabled, resolveReviewedMediaBinaryPath(process.env.SYNTX_OWNER_WAN26_I2V_FFPROBE_PATH, process.env.SYNTX_MEDIA_FFPROBE_PATH)
  );
  const ownerWan26R2vEnabled = readOwnerWan26R2vFlag(reviewedMediaFlagValue("SYNTX_OWNER_WAN26_R2V"));
  const ownerWan26R2vOperatorConfiguration = readOwnerWan26R2vOperatorConfiguration(
    ownerWan26R2vEnabled,
    resolveReviewedMediaBinaryPath(process.env.SYNTX_OWNER_WAN26_R2V_FFPROBE_PATH, process.env.SYNTX_MEDIA_FFPROBE_PATH),
    resolveReviewedMediaBinaryPath(process.env.SYNTX_OWNER_WAN26_R2V_FFMPEG_PATH, process.env.SYNTX_MEDIA_FFMPEG_PATH)
  );
  const ownerWan25I2vPreviewEnabled = readOwnerWan25I2vPreviewFlag(reviewedMediaFlagValue("SYNTX_OWNER_WAN25_I2V_PREVIEW"));
  const accountStatusEnabled = readOwnerFlag("SYNTX_OWNER_ACCOUNT_STATUS");
  const uploadedFilesEnabled = readOwnerFlag("SYNTX_OWNER_UPLOADED_FILES");
  const uploadFileEnabled = readOwnerFlag("SYNTX_OWNER_UPLOAD_FILE");
  const reconcileUploadedFileEnabled = readOwnerFlag("SYNTX_OWNER_RECONCILE_UPLOADED_FILE");
  const generateImageEnabled = readOwnerFlag("SYNTX_OWNER_GENERATE_IMAGE");
  const generateVideoEnabled = readOwnerFlag("SYNTX_OWNER_GENERATE_VIDEO");
  if (ownerDurableGenerationEnabled &&
      (ownerCurrentVideoReferencesEnabled || ownerSeedanceEditorEnabled || ownerRunwayI2vEnabled || ownerGrokI2vEnabled || ownerWan25T2vEnabled || ownerHiggsfieldDopEnabled || ownerHailuoInitialEnabled || ownerHappyHorseEnabled || ownerWan27I2vEnabled || ownerKlingMediaEnabled || ownerSwitchxVideoEnabled || ownerActTwoEnabled || ownerHeygen4Enabled || ownerWan27VideoEditEnabled || ownerKling4Enabled || ownerVeoOmniReferencesEnabled || ownerContractMediaEnabled || generateImageEnabled || generateVideoEnabled || ownerImageReferencesEnabled ||
        ownerGrokImageReferencesEnabled || ownerGrokT2iImageReferencesEnabled || ownerUniImageReferencesEnabled || ownerClarityUpscaleEnabled || ownerMagnificUpscaleEnabled ||
        ownerKontextImageReferencesEnabled || ownerWanImageReferencesEnabled || ownerStandardImageReferencesEnabled ||
        ownerRunwayImageReferencesEnabled || ownerSeedreamImageReferencesEnabled || ownerSeedreamEditorImageReferencesEnabled ||
        ownerWanT2vVideosEnabled || ownerWan30FirstLastVideosEnabled || ownerWan30ReferenceVideosEnabled || ownerWan30OmniVideosEnabled || ownerWan30EditVideosEnabled ||
        ownerElevenLabsTtsEnabled || ownerElevenLabsDialogueEnabled || ownerElevenLabsStsEnabled ||
        ownerSunoGenerationEnabled || ownerTopazAstraEnabled || ownerTopazEnhanceEnabled || ownerFlux3VideosEnabled || ownerGrokV2vEnabled || ownerWan27R2vEnabled || ownerWan26I2vEnabled || ownerWan26R2vEnabled || ownerWan25I2vPreviewEnabled ||
        ownerLumaT2vEnabled ||
        ownerHailuo01T2vEnabled ||
        ownerExpandedT2vEnabled ||
        ownerHailuo01DirectorT2vEnabled ||
        ownerHailuo23T2vEnabled || ownerHailuo02T2vEnabled || ownerSeedance20T2vEnabled || ownerSeedance25T2vEnabled || ownerKlingT2vEnabled || ownerKlingI2vEnabled || ownerKlingKeyframesEnabled || ownerKlingMotionControlEnabled || ownerHailuo02I2vEnabled || ownerVeoT2vEnabled || ownerVeoOmniT2vEnabled || ownerGrokT2vEnabled || ownerHailuoLiveT2vEnabled ||
        ownerVideo2AudioEnabled ||
        ownerFluxImageReferencesEnabled || ownerSoulImageReferencesEnabled ||
        ownerIdeogramImageReferencesEnabled || ownerWanT2iImageEnabled || ownerBananaInpaintImageReferencesEnabled)) {
    throw new Error("Durable owner generation cannot be combined with legacy paid generation tools.");
  }
  if (ownerImageReferencesEnabled) {
    const selected = loadSelectedDiscoveryCatalog();
    const referenceRegistry = loadGenerationContractRegistryV2(OWNER_IMAGE_REFERENCE_REGISTRY_VERSION);
    getOwnerImageReferenceCandidateStoreBinding(referenceRegistry, selected.discoveryCatalog);
  }
  const ownerGrokImageReferenceProfiles = ownerGrokImageReferencesEnabled
    ? loadPinnedOwnerGrokImageReferenceProfiles()
    : undefined;
  const durableRegistry = ownerDurableGenerationEnabled ? loadDurableGenerationRegistryV2() : null;
  const generationContractRegistry = ownerContractMediaEnabled
    ? loadPinnedGenerationContractRegistry()
    : undefined;
  const privateAuthProfile = createPrivateOwnerAuthProfileFromEnvironment();
  if (ownerDurableGenerationEnabled && privateAuthProfile === null) {
    throw new Error("Durable owner generation requires the existing private owner auth profile.");
  }
  let profileTransport: Transport | undefined;
  let closeProfile: (() => void) | undefined;
  let durableManager: OwnerDurableSessionManager | undefined;
  let durableManagerOwnsProfile = false;
  let closeDurableManager: (() => Promise<void>) | undefined;
  let closeOwnerImageReferences: (() => Promise<void>) | undefined;
  let runtime: ReturnType<typeof createObservedOwnerRuntime> | undefined;
  try {
    runtime = createObservedOwnerRuntime({
      accountStatusEnabled,
      uploadedFilesEnabled,
      uploadFileEnabled,
      reconcileUploadedFileEnabled,
      generateImageEnabled,
      generateVideoEnabled,
      ownerContractMediaEnabled,
      ownerImageReferencesEnabled,
      ownerGrokImageReferencesEnabled,
      ownerGrokT2iImageReferencesEnabled,
      ownerUniImageReferencesEnabled,
      ownerSoulCatalogShapeEnabled,
      ownerSoulCatalogShapeMaxItems,
      ownerSoulStyleOptionsEnabled,
      ownerSoulImageReferencesEnabled,
      ownerWanT2iImageEnabled,
      ownerClarityUpscaleEnabled,
      ownerMagnificUpscaleEnabled,
      ownerKontextImageReferencesEnabled,
      ownerWanImageReferencesEnabled,
      ownerStandardImageReferencesEnabled,
      ownerLocalImageFilesEnabled,
      ...(ownerLocalImageRoots === undefined ? {} : { ownerLocalImageRoots }),
      ...(ownerLocalImageFfmpegPath === undefined ? {} : { ownerLocalImageFfmpegPath }),
      ownerRunwayImageReferencesEnabled,
      ownerSeedreamImageReferencesEnabled,
      ownerSeedreamEditorImageReferencesEnabled,
      ownerWanT2vVideosEnabled,
      ...(ownerWanT2vAudioFfprobePath === undefined ? {} : {ownerWanT2vAudioFfprobePath}),
      ownerWan30FirstLastVideosEnabled,
      ownerWan30ReferenceVideosEnabled,
      ownerWan30OmniVideosEnabled,
      ownerWan30EditVideosEnabled,
      ...(ownerWan30EditOperatorConfiguration === undefined ? {} : {
        ownerWan30EditFfprobePath: ownerWan30EditOperatorConfiguration.ffprobePath
      }),
      ownerElevenLabsTtsEnabled,
      ownerElevenLabsDialogueEnabled,
      ownerElevenLabsStsEnabled,
      ...(ownerElevenLabsStsOperatorConfiguration === undefined ? {} : {
        ownerElevenLabsStsFfprobePath: ownerElevenLabsStsOperatorConfiguration.ffprobePath,
        ownerElevenLabsStsUploadDestination: ownerElevenLabsStsOperatorConfiguration.destination
      }),
      ...(ownerElevenLabsStsOperatorConfiguration?.ffmpegPath===undefined?{}:{ownerElevenLabsStsFfmpegPath:ownerElevenLabsStsOperatorConfiguration.ffmpegPath}),
      ownerSunoGenerationEnabled,
      ...(ownerSunoFfprobePath === undefined ? {} : { ownerSunoFfprobePath }),
      ownerTopazAstraEnabled,
      ...(ownerTopazAstraOperatorConfiguration === undefined ? {} : {
        ownerTopazAstraFfprobePath: ownerTopazAstraOperatorConfiguration.ffprobePath,
        ownerTopazAstraUploadDestination: ownerTopazAstraOperatorConfiguration.destination
      }),
      ownerTopazEnhanceEnabled,
      ...(ownerTopazEnhanceOperatorConfiguration === undefined ? {} : {
        ownerTopazEnhanceFfprobePath: ownerTopazEnhanceOperatorConfiguration.ffprobePath,
        ownerTopazEnhanceUploadDestination: ownerTopazEnhanceOperatorConfiguration.destination
      }),
      ownerFlux3VideosEnabled,
      ...(ownerFlux3VideoOperatorConfiguration === undefined ? {} : {
        ownerFlux3FfprobePath: ownerFlux3VideoOperatorConfiguration.ffprobePath,
        ownerFlux3UploadDestination: ownerFlux3VideoOperatorConfiguration.destination
      }),
      ownerGrokV2vEnabled,
      ...(ownerGrokV2vOperatorConfiguration === undefined ? {} : {
        ownerGrokV2vFfprobePath: ownerGrokV2vOperatorConfiguration.ffprobePath,
        ownerGrokV2vUploadDestination: ownerGrokV2vOperatorConfiguration.destination
      }),
      ownerWan27R2vEnabled,
      ...(ownerWan27R2vOperatorConfiguration === undefined ? {} : {
        ownerWan27R2vFfprobePath: ownerWan27R2vOperatorConfiguration.ffprobePath,
        ownerWan27R2vFfmpegPath: ownerWan27R2vOperatorConfiguration.ffmpegPath
      }),
      ownerWan26I2vEnabled,
      ...(ownerWan26I2vOperatorConfiguration === undefined ? {} : {
        ownerWan26I2vFfprobePath: ownerWan26I2vOperatorConfiguration.ffprobePath
      }),
      ownerWan26R2vEnabled,
      ...(ownerWan26R2vOperatorConfiguration === undefined ? {} : {
        ownerWan26R2vFfprobePath: ownerWan26R2vOperatorConfiguration.ffprobePath,
        ownerWan26R2vFfmpegPath: ownerWan26R2vOperatorConfiguration.ffmpegPath
      }),
      ownerWan25I2vPreviewEnabled,
      ownerLumaT2vEnabled,
      ownerHailuo01T2vEnabled,
      ownerExpandedT2vEnabled,
      ownerHailuo01DirectorT2vEnabled,
      ownerHailuo23T2vEnabled,
      ownerHailuo02T2vEnabled,
      ownerSeedance20T2vEnabled,
      ownerSeedance25T2vEnabled,
      ownerKlingT2vEnabled,
      ownerKlingI2vEnabled,
      ownerKlingKeyframesEnabled,
      ownerKlingMotionControlEnabled,
      ...(ownerKlingMotionControlFfprobePath === undefined ? {} : { ownerKlingMotionControlFfprobePath }),
      ownerHailuo02I2vEnabled,
      ownerVeoT2vEnabled,
      ownerVeoOmniT2vEnabled,
      ownerVeoOmniReferencesEnabled,
      ownerKling4Enabled,
      ownerWan27VideoEditEnabled,
      ...(ownerWan27VideoEditOperator === undefined ? {} : { ownerWan27VideoEditFfprobePath: ownerWan27VideoEditOperator.ffprobePath,
        ownerWan27VideoEditMaxVideoFileBytes: ownerWan27VideoEditOperator.maxVideoFileBytes }),
      ownerSeedanceEditorEnabled,
      ...(ownerSeedanceEditorOperator === undefined ? {} : { ownerSeedanceEditorFfprobePath: ownerSeedanceEditorOperator.ffprobePath,
        ownerSeedanceEditorMaxVideoFileBytes: ownerSeedanceEditorOperator.maxVideoFileBytes }),
      ownerRunwayI2vEnabled,
      ownerGrokI2vEnabled,
      ...(ownerGrokI2vOperator === undefined ? {} : { ownerGrokI2vUploadDestination: ownerGrokI2vOperator.uploadDestination }),
      ownerWan25T2vEnabled,
      ownerHiggsfieldDopEnabled,
      ...(ownerHiggsfieldDopOperator === undefined ? {} : {ownerHiggsfieldDopUploadDestination:ownerHiggsfieldDopOperator.uploadDestination}),
      ownerHailuoInitialEnabled,
      ...(ownerHailuoInitialOperator === undefined ? {} : {ownerHailuoInitialUploadDestination:ownerHailuoInitialOperator.uploadDestination}),
      ownerHappyHorseEnabled,
      ...(ownerHappyHorseOperator === undefined ? {} : {ownerHappyHorseUploadDestination:ownerHappyHorseOperator.uploadDestination,ownerHappyHorseFfprobePath:ownerHappyHorseOperator.ffprobePath}),
      ownerWan27I2vEnabled,
      ownerKlingMediaEnabled,
      ...(ownerKlingMediaOperator===undefined?{}:{ownerKlingMediaUploadDestination:ownerKlingMediaOperator.uploadDestination,ownerKlingMediaFfprobePath:ownerKlingMediaOperator.ffprobePath}),
      ownerSwitchxVideoEnabled,
      ...(ownerSwitchxVideoOperator===undefined?{}:{ownerSwitchxVideoUploadDestination:ownerSwitchxVideoOperator.uploadDestination,ownerSwitchxVideoFfprobePath:ownerSwitchxVideoOperator.ffprobePath}),
      ...(ownerSwitchxVideoOperator?.ffmpegPath===undefined?{}:{ownerSwitchxVideoFfmpegPath:ownerSwitchxVideoOperator.ffmpegPath}),
      ownerActTwoEnabled,
      ...(ownerActTwoOperator === undefined ? {} : { ownerActTwoUploadDestination: ownerActTwoOperator.uploadDestination,
        ownerActTwoFfprobePath: ownerActTwoOperator.ffprobePath }),
      ownerHeygen4Enabled,
      ...(ownerHeygen4Operator === undefined ? {} : { ownerHeygen4FfprobePath: ownerHeygen4Operator.ffprobePath }),
      ownerExistingVideoRecoveryEnabled,
      ...(ownerWan27I2vOperator === undefined ? {} : {ownerWan27I2vUploadDestination:ownerWan27I2vOperator.uploadDestination}),
      ...(ownerKling4Operator === undefined ? {} : { ownerKling4FfprobePath: ownerKling4Operator.ffprobePath,
        ownerKling4MaxVideoFileBytes: ownerKling4Operator.maxVideoFileBytes }),
      ...(ownerVeoOmniReferencesOperator === undefined ? {} : { ownerVeoOmniReferencesFfprobePath: ownerVeoOmniReferencesOperator.ffprobePath,
        ownerVeoOmniReferencesMaxFileBytes: ownerVeoOmniReferencesOperator.maxFileBytes }),
      ownerGrokT2vEnabled,
      ownerHailuoLiveT2vEnabled,
      ownerVideo2AudioEnabled,
      ownerCurrentVideoReferencesEnabled,
      ...(ownerCurrentVideoFfprobePath===undefined?{}:{ownerCurrentVideoFfprobePath}),
      ...(ownerCurrentVideoFfmpegPath===undefined?{}:{ownerCurrentVideoFfmpegPath}),
      ...(ownerVideo2AudioFfprobePath===undefined?{}:{ownerVideo2AudioFfprobePath}),
      ownerFluxImageReferencesEnabled,
      ownerIdeogramImageReferencesEnabled,
      ownerBananaInpaintImageReferencesEnabled,
      ...(ownerGrokImageReferenceProfiles === undefined ? {} : { ownerGrokImageReferenceProfiles }),
      ...(generationContractRegistry === undefined ? {} : { generationContractRegistry }),
      ...(privateAuthProfile === null ? {} : {
        authStore: privateAuthProfile.store,
        authBinding: privateAuthProfile.binding
      })
    });
    if (privateAuthProfile === null) {
      const referenceService = runtime.serverOptions.ownerImageReferences;
      const grokReferenceService = runtime.serverOptions.ownerGrokImageReferences;
      const grokT2iImageReferencesService = runtime.serverOptions.ownerGrokT2iImageReferences?.generationService;
      const uniImageReferencesService = runtime.serverOptions.ownerUniImageReferences?.generationService;
      const soulImageGenerationService = runtime.serverOptions.ownerSoulImageReferences?.generationService;
      const wanT2iImageGenerationService = runtime.serverOptions.ownerWanT2iImageReferences?.generationService;
      const soulShapeService = runtime.serverOptions.ownerSoulCatalogShape;
      const soulStyleOptionsService = soulImageGenerationService === undefined ? runtime.serverOptions.ownerSoulStyleOptions : undefined;
      const clarityUpscaleService = runtime.serverOptions.ownerClarityUpscale?.generationService;
      const magnificUpscaleService = runtime.serverOptions.ownerMagnificUpscale?.generationService;
      const kontextImageReferencesService = runtime.serverOptions.ownerKontextImageReferences?.generationService;
      const wanImageReferencesService = runtime.serverOptions.ownerWanImageReferences?.generationService;
      const standardImageReferencesService = combineOwnerServiceLifecycles(runtime.serverOptions.ownerStandardImageReferences?.generationService, runtime.serverOptions.ownerGpt26ImageReferences?.generationService);
      const runwayImageReferencesService = runtime.serverOptions.ownerRunwayImageReferences?.generationService;
      const seedreamImageReferencesService = combineOwnerServiceLifecycles(runtime.serverOptions.ownerSeedreamImageReferences?.generationService, runtime.serverOptions.ownerSeedream55ImageReferences?.generationService);
      const seedreamEditorImageReferencesService = runtime.serverOptions.ownerSeedreamEditorImageReferences?.generationService;
      const wanT2vVideosService = runtime.serverOptions.ownerWanT2vVideos?.generationService;
      const wan30FirstLastVideosService = runtime.serverOptions.ownerWan30FirstLastVideos?.generationService;
      const wan30ReferenceVideosService = runtime.serverOptions.ownerWan30ReferenceVideos?.generationService;
      const wan30OmniVideosService = runtime.serverOptions.ownerWan30OmniVideos?.generationService;
      const wan30EditVideosService = runtime.serverOptions.ownerWan30EditVideos?.generationService;
      const elevenLabsTtsService = runtime.serverOptions.ownerElevenLabsTts?.generationService;
      const elevenLabsDialogueService = runtime.serverOptions.ownerElevenLabsDialogue?.generationService;
      const elevenLabsStsGenerationService = runtime.serverOptions.ownerElevenLabsSts?.generationService;
      const sunoGenerationService = runtime.serverOptions.ownerSunoGeneration?.generationService;
      const topazAstraGenerationService = runtime.serverOptions.ownerTopazAstra?.generationService;
      const topazEnhanceGenerationService = runtime.serverOptions.ownerTopazEnhance?.generationService;
      const flux3VideoGenerationService = runtime.serverOptions.ownerFlux3Videos?.generationService;
      const lumaT2vGenerationService = runtime.serverOptions.ownerLumaT2v?.generationService;
      const grokV2vGenerationService = runtime.serverOptions.ownerGrokV2v?.generationService;
      const hailuo01T2vGenerationService = runtime.serverOptions.ownerHailuo01T2v?.generationService;
      const hailuo01DirectorT2vGenerationService = runtime.serverOptions.ownerHailuo01DirectorT2v?.generationService;
      const hailuo23T2vGenerationService = runtime.serverOptions.ownerHailuo23T2v?.generationService;
      const hailuo02T2vGenerationService = runtime.serverOptions.ownerHailuo02T2v?.generationService;
      const seedance20T2vGenerationService = runtime.serverOptions.ownerSeedance20T2v?.generationService;
      const klingT2vGenerationService = runtime.serverOptions.ownerKlingT2v?.generationService;
      const klingI2vGenerationService = runtime.serverOptions.ownerKlingI2v?.generationService;
      const klingKeyframesReferenceService = runtime.serverOptions.ownerKlingKeyframes?.referenceService;
      const klingMotionControlReferenceService = runtime.serverOptions.ownerKlingMotionControl?.referenceService;
      const klingMotionControlPresetReferenceService = runtime.serverOptions.ownerKlingMotionControl?.presetReferenceService;
      const klingMotionControlGenerationService = runtime.serverOptions.ownerKlingMotionControl?.generationService;
      const hailuo02I2vGenerationService = runtime.serverOptions.ownerHailuo02I2v?.generationService;
      const veoT2vGenerationService = runtime.serverOptions.ownerVeoT2v?.generationService ?? runtime.serverOptions.ownerVeoOmniT2v?.generationService ?? runtime.serverOptions.ownerVeoOmniReferences?.generationService;
      const grokT2vGenerationService = runtime.serverOptions.ownerGrokT2v?.generationService;
      const hailuoLiveT2vGenerationService = runtime.serverOptions.ownerHailuoLiveT2v?.generationService;
      const video2AudioGenerationService = runtime.serverOptions.ownerVideo2Audio?.generationService;
      const fluxImageReferencesService = runtime.serverOptions.ownerFluxImageReferences?.generationService;
      const ideogramImageReferencesService = runtime.serverOptions.ownerIdeogramImageReferences?.generationService;
      const bananaInpaintImageGenerationService = runtime.serverOptions.ownerBananaInpaintImageReferences?.generationService;
      const wan27R2vReferencesService = runtime.serverOptions.ownerWan27R2v;
      const wan26I2vService = runtime.serverOptions.ownerWan26I2v;
      const wan26R2vService = runtime.serverOptions.ownerWan26R2v;
      const wan25I2vPreviewService = runtime.serverOptions.ownerWan25I2vPreview;
      if (referenceService === undefined && grokReferenceService === undefined && grokT2iImageReferencesService === undefined && uniImageReferencesService === undefined &&
          soulImageGenerationService === undefined && soulShapeService === undefined && soulStyleOptionsService === undefined && clarityUpscaleService === undefined &&
          wanT2iImageGenerationService === undefined &&
          magnificUpscaleService === undefined && kontextImageReferencesService === undefined &&
          wanImageReferencesService === undefined && standardImageReferencesService === undefined &&
          runwayImageReferencesService === undefined && seedreamImageReferencesService === undefined &&
          seedreamEditorImageReferencesService === undefined &&
          wanT2vVideosService === undefined && wan30FirstLastVideosService === undefined && wan30ReferenceVideosService === undefined && wan30OmniVideosService === undefined && wan30EditVideosService === undefined &&
          elevenLabsTtsService === undefined && elevenLabsDialogueService === undefined &&
          elevenLabsStsGenerationService === undefined &&
          sunoGenerationService === undefined &&
          topazAstraGenerationService === undefined &&
          topazEnhanceGenerationService === undefined &&
          flux3VideoGenerationService === undefined &&
          grokV2vGenerationService === undefined &&
          lumaT2vGenerationService === undefined &&
          hailuo01T2vGenerationService === undefined &&
          hailuo01DirectorT2vGenerationService === undefined &&
          hailuo23T2vGenerationService === undefined && hailuo02T2vGenerationService === undefined && seedance20T2vGenerationService === undefined && klingT2vGenerationService === undefined && klingI2vGenerationService === undefined && klingKeyframesReferenceService === undefined && veoT2vGenerationService === undefined && grokT2vGenerationService === undefined && hailuoLiveT2vGenerationService === undefined &&
          video2AudioGenerationService === undefined &&
          fluxImageReferencesService === undefined && ideogramImageReferencesService === undefined &&
          bananaInpaintImageGenerationService === undefined && hailuo02I2vGenerationService === undefined && wan27R2vReferencesService === undefined && wan26I2vService === undefined && wan26R2vService === undefined && wan25I2vPreviewService === undefined &&
          klingMotionControlReferenceService === undefined && klingMotionControlPresetReferenceService === undefined && klingMotionControlGenerationService === undefined) {
        await runStdioServer(runtime.application, { ...runtime.serverOptions, ...localImageFileTransport, selfUpdateApply: isSelfUpdateEnabled() });
        return;
      }
      const serverOptions = { ...runtime.serverOptions, ...localImageFileTransport, selfUpdateApply: isSelfUpdateEnabled() };
      const server = createMcpServer(runtime.application, serverOptions);
      profileTransport = withOmittedAuthArguments(new StdioServerTransport(input, process.stdout, { maxBufferSize: readOwnerStdioMaxBufferBytes(process.env.SYNTX_STDIO_MAX_BUFFER_BYTES) }));
      closeOwnerImageReferences = closeOwnerReadServicesOnTransportEof(
        profileTransport,
        referenceService,
        grokReferenceService,
        soulShapeService,
        soulStyleOptionsService,
        undefined,
        input,
        clarityUpscaleService,
        magnificUpscaleService,
        kontextImageReferencesService,
        wanImageReferencesService,
        standardImageReferencesService,
        runwayImageReferencesService,
        seedreamImageReferencesService,
        fluxImageReferencesService,
        ideogramImageReferencesService,
        grokT2iImageReferencesService,
        uniImageReferencesService,
        soulImageGenerationService,
        soulImageGenerationService !== undefined || wanT2iImageGenerationService !== undefined ||
          bananaInpaintImageGenerationService !== undefined || seedreamEditorImageReferencesService !== undefined ||
          elevenLabsTtsService !== undefined || elevenLabsDialogueService !== undefined || sunoGenerationService !== undefined || topazAstraGenerationService !== undefined || lumaT2vGenerationService !== undefined ||
          topazEnhanceGenerationService !== undefined ||
          flux3VideoGenerationService !== undefined ||
          grokV2vGenerationService !== undefined ||
          hailuo01T2vGenerationService !== undefined || runtime.serverOptions.ownerExpandedT2v !== undefined || hailuo01DirectorT2vGenerationService !== undefined || hailuo23T2vGenerationService !== undefined || hailuo02T2vGenerationService !== undefined || seedance20T2vGenerationService !== undefined || klingT2vGenerationService !== undefined || klingI2vGenerationService !== undefined || veoT2vGenerationService !== undefined ||
          video2AudioGenerationService !== undefined || hailuo02I2vGenerationService !== undefined || wan25I2vPreviewService !== undefined || klingMotionControlReferenceService !== undefined ||
          klingMotionControlPresetReferenceService !== undefined || klingMotionControlGenerationService !== undefined,
        wanT2iImageGenerationService,
        bananaInpaintImageGenerationService,
        runtime.ownerSeedreamEditorImageReferencesLifecycle,
        runtime.ownerWanT2vVideosLifecycle,
        runtime.ownerElevenLabsTtsLifecycle,
        runtime.ownerSunoGenerationLifecycle,
        runtime.ownerLumaT2vLifecycle,
        runtime.ownerHailuo01T2vLifecycle,
        runtime.ownerHailuo01DirectorT2vLifecycle,
        runtime.ownerHailuo23T2vLifecycle,
        runtime.ownerVideo2AudioLifecycle,
        runtime.ownerHailuo02T2vLifecycle,
        runtime.ownerElevenLabsDialogueLifecycle,
        runtime.ownerElevenLabsStsLifecycle,
        runtime.ownerSeedance20T2vLifecycle,
        runtime.ownerKlingT2vLifecycle,
        combineOwnerServiceLifecycles(runtime.ownerVeoT2vLifecycle, runtime.ownerVeoOmniT2vLifecycle, runtime.ownerVeoOmniReferencesLifecycle),
        runtime.ownerGrokT2vLifecycle,
        runtime.ownerHailuoLiveT2vLifecycle,
        runtime.ownerKlingI2vLifecycle,
        runtime.ownerTopazAstraLifecycle,
        runtime.ownerHailuo02I2vLifecycle,
        runtime.ownerWan27R2vLifecycle,
        combineOwnerServiceLifecycles(runtime.ownerExpandedT2vLifecycle, runtime.ownerKlingKeyframesLifecycle, runtime.ownerKlingMotionControlLifecycle, runtime.ownerKling4Lifecycle, runtime.ownerWan27VideoEditLifecycle, runtime.ownerSeedanceEditorLifecycle, runtime.ownerRunwayI2vLifecycle, runtime.ownerGrokI2vLifecycle,runtime.ownerWan25T2vLifecycle,runtime.ownerHiggsfieldDopLifecycle,runtime.ownerHailuoInitialLifecycle,runtime.ownerHappyHorseLifecycle,runtime.ownerWan27I2vLifecycle,runtime.ownerSeedance25T2vLifecycle,runtime.ownerKlingMediaLifecycle,runtime.ownerSwitchxVideoLifecycle,runtime.ownerActTwoLifecycle,runtime.ownerHeygen4Lifecycle,runtime.ownerExistingVideoRecoveryLifecycle,runtime.ownerCurrentVideoLifecycle),
        runtime.ownerWan26I2vLifecycle,
        runtime.ownerWan25I2vPreviewLifecycle,
        runtime.ownerWan26R2vLifecycle,
        runtime.ownerWan30FirstLastVideosLifecycle,
        runtime.ownerWan30ReferenceVideosLifecycle,
        runtime.ownerWan30OmniVideosLifecycle,
        runtime.ownerWan30EditVideosLifecycle,
        runtime.ownerTopazEnhanceLifecycle,
        runtime.ownerFlux3VideosLifecycle,
        runtime.ownerGrokV2vLifecycle
      );
      await server.connect(profileTransport);
      return;
    }

    let serverOptions = { ...runtime.serverOptions, ...localImageFileTransport, selfUpdateApply: isSelfUpdateEnabled() };
    if (ownerDurableGenerationEnabled) {
      const managerPromise = createOwnerDurableSessionManager({
        authProfile: privateAuthProfile,
        linkService: runtime.linkService,
        catalog: runtime.catalog,
        registry: durableRegistry,
        createContext: createOwnerDurableLiveContextFactory({ fetchImpl: globalThis.fetch })
      });
      durableManagerOwnsProfile = true;
      durableManager = await managerPromise;
      const durableService = new OwnerDurableLiveGenerationService(
        durableManager,
        durableRegistry,
        durableRegistry === null ? null : runtime.catalogVersion
      );
      serverOptions = {
        ...serverOptions,
        ...(durableRegistry === null ? {} : { generationContractRegistryV2: durableRegistry }),
        ownerDurableGeneration: durableService
      };
    }
    const server = createMcpServer(runtime.application, serverOptions);
    // Owner paid fuse on the profile transport: refuses paid calls while the reconcile flag exists and records paid
    // work the lease must flag on release (owner-paid-fuse.ts). Same protection behind the gateway and as local stdio.
    profileTransport = withOwnerPaidFuse(
      withOmittedAuthArguments(new StdioServerTransport(input, process.stdout, { maxBufferSize: readOwnerStdioMaxBufferBytes(process.env.SYNTX_STDIO_MAX_BUFFER_BYTES) })),
      privateAuthProfile.profileDirectory
    );
    closeOnSigterm(input);
    if (durableManager === undefined) {
      const referenceService = runtime.serverOptions.ownerImageReferences;
      const grokReferenceService = runtime.serverOptions.ownerGrokImageReferences;
      const grokT2iImageReferencesService = runtime.serverOptions.ownerGrokT2iImageReferences?.generationService;
      const uniImageReferencesService = runtime.serverOptions.ownerUniImageReferences?.generationService;
      const soulImageGenerationService = runtime.serverOptions.ownerSoulImageReferences?.generationService;
      const wanT2iImageGenerationService = runtime.serverOptions.ownerWanT2iImageReferences?.generationService;
      const soulShapeService = runtime.serverOptions.ownerSoulCatalogShape;
      const soulStyleOptionsService = soulImageGenerationService === undefined ? runtime.serverOptions.ownerSoulStyleOptions : undefined;
      const clarityUpscaleService = runtime.serverOptions.ownerClarityUpscale?.generationService;
      const magnificUpscaleService = runtime.serverOptions.ownerMagnificUpscale?.generationService;
      const kontextImageReferencesService = runtime.serverOptions.ownerKontextImageReferences?.generationService;
      const wanImageReferencesService = runtime.serverOptions.ownerWanImageReferences?.generationService;
      const standardImageReferencesService = combineOwnerServiceLifecycles(runtime.serverOptions.ownerStandardImageReferences?.generationService, runtime.serverOptions.ownerGpt26ImageReferences?.generationService);
      const runwayImageReferencesService = runtime.serverOptions.ownerRunwayImageReferences?.generationService;
      const seedreamImageReferencesService = combineOwnerServiceLifecycles(runtime.serverOptions.ownerSeedreamImageReferences?.generationService, runtime.serverOptions.ownerSeedream55ImageReferences?.generationService);
      const seedreamEditorImageReferencesService = runtime.serverOptions.ownerSeedreamEditorImageReferences?.generationService;
      const wanT2vVideosService = runtime.serverOptions.ownerWanT2vVideos?.generationService;
      const wan30FirstLastVideosService = runtime.serverOptions.ownerWan30FirstLastVideos?.generationService;
      const wan30ReferenceVideosService = runtime.serverOptions.ownerWan30ReferenceVideos?.generationService;
      const wan30OmniVideosService = runtime.serverOptions.ownerWan30OmniVideos?.generationService;
      const flux3VideoGenerationService = runtime.serverOptions.ownerFlux3Videos?.generationService;
      const elevenLabsTtsService = runtime.serverOptions.ownerElevenLabsTts?.generationService;
      const grokV2vGenerationService = runtime.serverOptions.ownerGrokV2v?.generationService;
      const elevenLabsDialogueService = runtime.serverOptions.ownerElevenLabsDialogue?.generationService;
      const elevenLabsStsGenerationService = runtime.serverOptions.ownerElevenLabsSts?.generationService;
      const sunoGenerationService = runtime.serverOptions.ownerSunoGeneration?.generationService;
      const topazAstraGenerationService = runtime.serverOptions.ownerTopazAstra?.generationService;
      const topazEnhanceGenerationService = runtime.serverOptions.ownerTopazEnhance?.generationService;
      const lumaT2vGenerationService = runtime.serverOptions.ownerLumaT2v?.generationService;
      const hailuo01T2vGenerationService = runtime.serverOptions.ownerHailuo01T2v?.generationService;
      const hailuo01DirectorT2vGenerationService = runtime.serverOptions.ownerHailuo01DirectorT2v?.generationService;
      const hailuo23T2vGenerationService = runtime.serverOptions.ownerHailuo23T2v?.generationService;
      const hailuo02T2vGenerationService = runtime.serverOptions.ownerHailuo02T2v?.generationService;
      const seedance20T2vGenerationService = runtime.serverOptions.ownerSeedance20T2v?.generationService;
      const klingT2vGenerationService = runtime.serverOptions.ownerKlingT2v?.generationService;
      const klingI2vGenerationService = runtime.serverOptions.ownerKlingI2v?.generationService;
      const klingKeyframesReferenceService = runtime.serverOptions.ownerKlingKeyframes?.referenceService;
      const hailuo02I2vGenerationService = runtime.serverOptions.ownerHailuo02I2v?.generationService;
      const veoT2vGenerationService = runtime.serverOptions.ownerVeoT2v?.generationService ?? runtime.serverOptions.ownerVeoOmniT2v?.generationService ?? runtime.serverOptions.ownerVeoOmniReferences?.generationService;
      const grokT2vGenerationService = runtime.serverOptions.ownerGrokT2v?.generationService;
      const hailuoLiveT2vGenerationService = runtime.serverOptions.ownerHailuoLiveT2v?.generationService;
      const video2AudioGenerationService = runtime.serverOptions.ownerVideo2Audio?.generationService;
      const fluxImageReferencesService = runtime.serverOptions.ownerFluxImageReferences?.generationService;
      const ideogramImageReferencesService = runtime.serverOptions.ownerIdeogramImageReferences?.generationService;
      const bananaInpaintImageGenerationService = runtime.serverOptions.ownerBananaInpaintImageReferences?.generationService;
      const wan27R2vReferencesService = runtime.serverOptions.ownerWan27R2v;
      const wan27R2vGenerationService = runtime.serverOptions.ownerWan27R2v?.generationService;
      const wan26I2vService = runtime.serverOptions.ownerWan26I2v;
      const wan26R2vService = runtime.serverOptions.ownerWan26R2v;
      const wan25I2vPreviewService = runtime.serverOptions.ownerWan25I2vPreview;
      const klingMotionControlReferenceService = runtime.serverOptions.ownerKlingMotionControl?.referenceService;
      const klingMotionControlPresetReferenceService = runtime.serverOptions.ownerKlingMotionControl?.presetReferenceService;
      const klingMotionControlGenerationService = runtime.serverOptions.ownerKlingMotionControl?.generationService;
      if (referenceService === undefined && grokReferenceService === undefined && grokT2iImageReferencesService === undefined && uniImageReferencesService === undefined &&
          soulImageGenerationService === undefined && soulShapeService === undefined && soulStyleOptionsService === undefined && clarityUpscaleService === undefined &&
          wanT2iImageGenerationService === undefined &&
          magnificUpscaleService === undefined && kontextImageReferencesService === undefined &&
          wanImageReferencesService === undefined && standardImageReferencesService === undefined &&
          runwayImageReferencesService === undefined && seedreamImageReferencesService === undefined &&
          seedreamEditorImageReferencesService === undefined &&
          wanT2vVideosService === undefined &&
          wan30FirstLastVideosService === undefined && wan30ReferenceVideosService === undefined && wan30OmniVideosService === undefined && runtime.serverOptions.ownerWan30EditVideos === undefined &&
          flux3VideoGenerationService === undefined &&
          grokV2vGenerationService === undefined &&
          elevenLabsTtsService === undefined && elevenLabsDialogueService === undefined &&
          elevenLabsStsGenerationService === undefined &&
          sunoGenerationService === undefined &&
          topazAstraGenerationService === undefined &&
          topazEnhanceGenerationService === undefined &&
          lumaT2vGenerationService === undefined &&
          hailuo01T2vGenerationService === undefined &&
          hailuo01DirectorT2vGenerationService === undefined &&
          hailuo23T2vGenerationService === undefined && hailuo02T2vGenerationService === undefined && seedance20T2vGenerationService === undefined && klingT2vGenerationService === undefined && klingI2vGenerationService === undefined && klingKeyframesReferenceService === undefined && veoT2vGenerationService === undefined && grokT2vGenerationService === undefined && hailuoLiveT2vGenerationService === undefined &&
          video2AudioGenerationService === undefined &&
          fluxImageReferencesService === undefined && ideogramImageReferencesService === undefined &&
          bananaInpaintImageGenerationService === undefined && hailuo02I2vGenerationService === undefined && wan27R2vReferencesService === undefined && wan26I2vService === undefined && wan26R2vService === undefined && wan25I2vPreviewService === undefined &&
          klingMotionControlReferenceService === undefined && klingMotionControlPresetReferenceService === undefined && klingMotionControlGenerationService === undefined) {
        closeProfile = closePrivateOwnerAuthProfileOnTransportEof(profileTransport, privateAuthProfile, input);
      } else {
        closeOwnerImageReferences = closeOwnerReadServicesOnTransportEof(
          profileTransport,
          referenceService,
          grokReferenceService,
          soulShapeService,
          soulStyleOptionsService,
          () => privateAuthProfile.close(),
          input,
          clarityUpscaleService,
          magnificUpscaleService,
          kontextImageReferencesService,
          wanImageReferencesService,
          standardImageReferencesService,
          runwayImageReferencesService,
          seedreamImageReferencesService,
          fluxImageReferencesService,
          ideogramImageReferencesService,
          grokT2iImageReferencesService,
          uniImageReferencesService,
          soulImageGenerationService,
          soulImageGenerationService !== undefined || wanT2iImageGenerationService !== undefined ||
            bananaInpaintImageGenerationService !== undefined || seedreamEditorImageReferencesService !== undefined ||
            elevenLabsTtsService !== undefined || elevenLabsDialogueService !== undefined || sunoGenerationService !== undefined || topazAstraGenerationService !== undefined || topazEnhanceGenerationService !== undefined || flux3VideoGenerationService !== undefined || grokV2vGenerationService !== undefined || lumaT2vGenerationService !== undefined ||
            hailuo01T2vGenerationService !== undefined || runtime.serverOptions.ownerExpandedT2v !== undefined || hailuo01DirectorT2vGenerationService !== undefined || hailuo23T2vGenerationService !== undefined || hailuo02T2vGenerationService !== undefined || seedance20T2vGenerationService !== undefined || klingT2vGenerationService !== undefined || klingI2vGenerationService !== undefined || veoT2vGenerationService !== undefined ||
            video2AudioGenerationService !== undefined || hailuo02I2vGenerationService !== undefined || wan27R2vGenerationService !== undefined || wan25I2vPreviewService !== undefined ||
            klingMotionControlReferenceService !== undefined || klingMotionControlPresetReferenceService !== undefined || klingMotionControlGenerationService !== undefined,
          wanT2iImageGenerationService,
          bananaInpaintImageGenerationService,
          runtime.ownerSeedreamEditorImageReferencesLifecycle,
          runtime.ownerWanT2vVideosLifecycle,
          runtime.ownerElevenLabsTtsLifecycle,
          runtime.ownerSunoGenerationLifecycle,
          runtime.ownerLumaT2vLifecycle,
          runtime.ownerHailuo01T2vLifecycle,
          runtime.ownerHailuo01DirectorT2vLifecycle,
          runtime.ownerHailuo23T2vLifecycle,
          runtime.ownerVideo2AudioLifecycle,
          runtime.ownerHailuo02T2vLifecycle,
          runtime.ownerElevenLabsDialogueLifecycle,
          runtime.ownerElevenLabsStsLifecycle,
          runtime.ownerSeedance20T2vLifecycle,
          runtime.ownerKlingT2vLifecycle,
          combineOwnerServiceLifecycles(runtime.ownerVeoT2vLifecycle, runtime.ownerVeoOmniT2vLifecycle, runtime.ownerVeoOmniReferencesLifecycle),
          runtime.ownerGrokT2vLifecycle,
          runtime.ownerHailuoLiveT2vLifecycle,
          runtime.ownerKlingI2vLifecycle,
          runtime.ownerTopazAstraLifecycle,
          runtime.ownerHailuo02I2vLifecycle,
          runtime.ownerWan27R2vLifecycle,
          combineOwnerServiceLifecycles(runtime.ownerExpandedT2vLifecycle, runtime.ownerKlingKeyframesLifecycle, runtime.ownerKlingMotionControlLifecycle, runtime.ownerKling4Lifecycle, runtime.ownerWan27VideoEditLifecycle, runtime.ownerSeedanceEditorLifecycle, runtime.ownerRunwayI2vLifecycle, runtime.ownerGrokI2vLifecycle,runtime.ownerWan25T2vLifecycle,runtime.ownerHiggsfieldDopLifecycle,runtime.ownerHailuoInitialLifecycle,runtime.ownerHappyHorseLifecycle,runtime.ownerWan27I2vLifecycle,runtime.ownerSeedance25T2vLifecycle,runtime.ownerKlingMediaLifecycle,runtime.ownerSwitchxVideoLifecycle,runtime.ownerActTwoLifecycle,runtime.ownerHeygen4Lifecycle,runtime.ownerExistingVideoRecoveryLifecycle,runtime.ownerCurrentVideoLifecycle),
          runtime.ownerWan26I2vLifecycle,
          runtime.ownerWan25I2vPreviewLifecycle,
          runtime.ownerWan26R2vLifecycle,
          runtime.ownerWan30FirstLastVideosLifecycle,
          runtime.ownerWan30ReferenceVideosLifecycle,
          runtime.ownerWan30OmniVideosLifecycle,
          runtime.ownerWan30EditVideosLifecycle,
          runtime.ownerTopazEnhanceLifecycle,
          runtime.ownerFlux3VideosLifecycle,
          runtime.ownerGrokV2vLifecycle
        );
      }
    } else {
      closeDurableManager = closeOwnerDurableSessionOnTransportEof(
        profileTransport,
        async () => {
          const errors: unknown[] = [];
          try { await runtime?.serverOptions.ownerSoulCatalogShape?.close(); } catch (error) { errors.push(error); }
          try { await runtime?.serverOptions.ownerSoulStyleOptions?.close(); } catch (error) { errors.push(error); }
          try { await durableManager!.close(); } catch (error) { errors.push(error); }
          if (errors.length === 1) throw errors[0];
          if (errors.length > 1) throw new AggregateError(errors, "Owner Soul and durable services did not close cleanly.");
        },
        input
      );
    }
    await server.connect(profileTransport);
  } catch (error) {
    let cleanupError: unknown;
    const startupCleanup = getObservedOwnerRuntimeStartupCleanup(error);
    if (startupCleanup !== undefined) {
      try { await startupCleanup; } catch (closeError) { cleanupError = closeError; }
    }
    if (closeOwnerImageReferences !== undefined) {
      try { await closeOwnerImageReferences(); } catch (closeError) { cleanupError = closeError; }
    } else if (runtime !== undefined) {
      for (const service of [runtime.serverOptions.ownerImageReferences, runtime.serverOptions.ownerGrokImageReferences,
        runtime.serverOptions.ownerSoulImageReferences?.generationService,
        runtime.serverOptions.ownerGrokT2iImageReferences?.generationService,
        runtime.serverOptions.ownerWanT2iImageReferences?.generationService,
        runtime.serverOptions.ownerUniImageReferences?.generationService,
        runtime.serverOptions.ownerSoulCatalogShape,
        ...(runtime.serverOptions.ownerSoulImageReferences === undefined ? [runtime.serverOptions.ownerSoulStyleOptions] : []),
        runtime.serverOptions.ownerClarityUpscale?.generationService,
        runtime.serverOptions.ownerMagnificUpscale?.generationService,
        runtime.serverOptions.ownerKontextImageReferences?.generationService,
        runtime.serverOptions.ownerWanImageReferences?.generationService,
        combineOwnerServiceLifecycles(runtime.serverOptions.ownerStandardImageReferences?.generationService, runtime.serverOptions.ownerGpt26ImageReferences?.generationService),
        runtime.serverOptions.ownerRunwayImageReferences?.generationService,
        combineOwnerServiceLifecycles(runtime.serverOptions.ownerSeedreamImageReferences?.generationService, runtime.serverOptions.ownerSeedream55ImageReferences?.generationService),
        runtime.ownerSeedreamEditorImageReferencesLifecycle,
        runtime.ownerWanT2vVideosLifecycle,
        runtime.ownerWan30FirstLastVideosLifecycle,
        runtime.ownerWan30ReferenceVideosLifecycle,
        runtime.ownerWan30OmniVideosLifecycle,
        runtime.ownerWan30EditVideosLifecycle,
        runtime.ownerElevenLabsTtsLifecycle,
        runtime.ownerSunoGenerationLifecycle,
        runtime.ownerLumaT2vLifecycle,
        runtime.ownerHailuo01T2vLifecycle,
        runtime.ownerHailuo01DirectorT2vLifecycle,
        runtime.ownerHailuo23T2vLifecycle,
        runtime.ownerVideo2AudioLifecycle,
        runtime.ownerHailuo02T2vLifecycle,
        runtime.ownerElevenLabsDialogueLifecycle,
        runtime.ownerElevenLabsStsLifecycle,
        runtime.ownerSeedance20T2vLifecycle,
        runtime.ownerKlingT2vLifecycle,
        combineOwnerServiceLifecycles(runtime.ownerVeoT2vLifecycle, runtime.ownerVeoOmniT2vLifecycle, runtime.ownerVeoOmniReferencesLifecycle),
        runtime.ownerGrokT2vLifecycle,
        runtime.ownerHailuoLiveT2vLifecycle,
        runtime.ownerKlingI2vLifecycle,
        runtime.ownerTopazAstraLifecycle,
        runtime.ownerHailuo02I2vLifecycle,
        runtime.ownerWan27R2vLifecycle,
        runtime.ownerWan26I2vLifecycle,
        runtime.ownerWan26R2vLifecycle,
        runtime.ownerWan25I2vPreviewLifecycle,
        runtime.ownerKlingKeyframesLifecycle,
        runtime.ownerKlingMotionControlLifecycle,
        runtime.ownerKling4Lifecycle,
        runtime.ownerWan27VideoEditLifecycle,
        runtime.ownerSeedanceEditorLifecycle,
        runtime.ownerRunwayI2vLifecycle,
        runtime.ownerGrokI2vLifecycle,
        runtime.ownerWan25T2vLifecycle,
        runtime.ownerHiggsfieldDopLifecycle,
        runtime.ownerHailuoInitialLifecycle,
        runtime.ownerHappyHorseLifecycle,
        runtime.ownerWan27I2vLifecycle,
          runtime.ownerActTwoLifecycle,
          runtime.ownerHeygen4Lifecycle,
          runtime.ownerExistingVideoRecoveryLifecycle,
          runtime.ownerCurrentVideoLifecycle,
        runtime.ownerSeedance25T2vLifecycle,
        runtime.ownerKlingMediaLifecycle,
        runtime.ownerSwitchxVideoLifecycle,
        runtime.serverOptions.ownerFluxImageReferences?.generationService,
        runtime.serverOptions.ownerIdeogramImageReferences?.generationService,
        runtime.serverOptions.ownerBananaInpaintImageReferences?.generationService]) {
        if (service === undefined) continue;
        try { await service.close(); } catch (closeError) { cleanupError ??= closeError; }
      }
    }
    if (privateAuthProfile !== null) {
      if (profileTransport !== undefined) {
        try { await profileTransport.close(); } catch (closeError) { cleanupError = closeError; }
      }
      if (durableManager !== undefined) {
        try {
          if (closeDurableManager !== undefined) await closeDurableManager();
          else await durableManager.close();
        } catch (closeError) { cleanupError ??= closeError; }
      } else if (!durableManagerOwnsProfile && closeOwnerImageReferences === undefined) {
        if (closeProfile !== undefined) {
          try { closeProfile(); } catch (closeError) { cleanupError ??= closeError; }
        } else {
          try { privateAuthProfile.close(); } catch (closeError) { cleanupError ??= closeError; }
        }
      }
    }
    if (cleanupError !== undefined) {
      throw new AggregateError([error, cleanupError], "Owner stdio startup failed and cleanup was incomplete.");
    }
    throw error;
  }
}

/**
 * SIGTERM closes the owner exactly like stdin EOF: the EOF closers (below) release the profile lease cleanly, so a
 * slow but orderly stop is not mistaken for a dead owner (which would raise the reconcile flag on the next start).
 */
export function closeOnSigterm(input: Readable, signals: Pick<NodeJS.Process, "once"> = process): void {
  signals.once("SIGTERM", () => { input.emit("end"); });
}

/** Attach profile cleanup to stdio EOF without replacing the existing handler. */
export function closePrivateOwnerAuthProfileOnTransportEof(
  transport: Transport,
  profile: PrivateOwnerAuthProfile,
  input: Readable = process.stdin
): () => void {
  const originalOnClose = transport.onclose;
  let closeRequested = false;
  let originalCloseCalled = false;
  let profileCloseAttempted = false;
  let profileCloseError: unknown;
  const closeProfileOnce = (): void => {
    input.off("end", onInputEnd);
    if (profileCloseAttempted) {
      if (profileCloseError !== undefined) throw profileCloseError;
      return;
    }
    profileCloseAttempted = true;
    try { profile.close(); }
    catch (error) {
      profileCloseError = error;
      throw error;
    }
  };
  const onInputEnd = (): void => {
    if (closeRequested) return;
    closeRequested = true;
    void transport.close().catch(() => {
      process.exitCode = 1;
      try { closeProfileOnce(); } catch { process.exitCode = 1; }
    });
  };
  input.on("end", onInputEnd);
  transport.onclose = () => {
    try {
      if (!originalCloseCalled) {
        originalCloseCalled = true;
        originalOnClose?.();
      }
    }
    finally {
      try { closeProfileOnce(); }
      catch { process.exitCode = 1; }
    }
  };
  return closeProfileOnce;
}

/** Close request-scoped reference state before releasing the owner auth profile. */
export function closeOwnerImageReferenceServiceOnTransportEof(
  transport: Transport,
  service: { close(): Promise<void> },
  closeAfter?: () => void,
  input: Readable = process.stdin,
  closeAfterOnlyOnSuccessfulDrain = false
): () => Promise<void> {
  const originalOnClose = transport.onclose;
  let closePromise: Promise<void> | undefined;
  let closeRequested = false;
  let originalCloseCalled = false;
  const reportFailure = (): void => { process.exitCode = 1; };
  const closeOnce = (): Promise<void> => {
    input.off("end", onInputEnd);
    if (closePromise !== undefined) return closePromise;
    closePromise = Promise.resolve().then(async () => {
      let referenceCloseError: unknown;
      try { await service.close(); } catch (error) { referenceCloseError = error; }
      if (!closeAfterOnlyOnSuccessfulDrain || referenceCloseError === undefined) {
        try { closeAfter?.(); }
        catch (error) {
          if (referenceCloseError !== undefined) {
            throw new AggregateError([referenceCloseError, error], "Owner reference shutdown was incomplete.");
          }
          throw error;
        }
      }
      if (referenceCloseError !== undefined) throw referenceCloseError;
    });
    void closePromise.catch(reportFailure);
    return closePromise;
  };
  const onInputEnd = (): void => {
    if (closeRequested) return;
    closeRequested = true;
    void (async () => {
      try { await closeOnce(); } catch { reportFailure(); }
      try { await transport.close(); } catch { reportFailure(); }
    })().catch(reportFailure);
  };

  input.on("end", onInputEnd);
  transport.onclose = () => {
    try {
      if (!originalCloseCalled) {
        originalCloseCalled = true;
        originalOnClose?.();
      }
    } catch { reportFailure(); }
    void closeOnce().catch(reportFailure);
  };
  return closeOnce;
}

/** Close both opt-in reference services before releasing the owner auth profile. */
export function closeOwnerImageReferenceServicesOnTransportEof(
  transport: Transport,
  imageService: { close(): Promise<void> } | undefined,
  grokService: { close(): Promise<void> } | undefined,
  closeAfter?: () => void,
  input: Readable = process.stdin
): () => Promise<void> {
  if (imageService === undefined && grokService === undefined) {
    throw new Error("OWNER_REFERENCE_SERVICE_REQUIRED");
  }
  return closeOwnerImageReferenceServiceOnTransportEof(
    transport,
    {
      async close() {
        const errors: unknown[] = [];
        for (const service of [imageService, grokService]) {
          if (service === undefined) continue;
          try { await service.close(); } catch (error) { errors.push(error); }
        }
        if (errors.length === 1) throw errors[0];
        if (errors.length > 1) throw new AggregateError(errors, "Owner reference services did not close cleanly.");
      }
    },
    closeAfter,
    input
  );
}

/** Close all explicitly enabled owner read services before releasing auth. */
export function closeOwnerReadServicesOnTransportEof(
  transport: Transport,
  imageService: { close(): Promise<void> } | undefined,
  grokService: { close(): Promise<void> } | undefined,
  soulShapeService: { close(): Promise<void> } | undefined,
  soulStyleOptionsService: { close(): Promise<void> } | undefined,
  closeAfter?: () => void,
  input: Readable = process.stdin,
  clarityUpscaleService?: { close(): Promise<void> } | undefined,
  magnificUpscaleService?: { close(): Promise<void> } | undefined,
  kontextImageReferencesService?: { close(): Promise<void> } | undefined,
  wanImageReferencesService?: { close(): Promise<void> } | undefined,
  standardImageReferencesService?: { close(): Promise<void> } | undefined,
  runwayImageReferencesService?: { close(): Promise<void> } | undefined,
  seedreamImageReferencesService?: { close(): Promise<void> } | undefined,
  fluxImageReferencesService?: { close(): Promise<void> } | undefined,
  ideogramImageReferencesService?: { close(): Promise<void> } | undefined,
  grokT2iImageReferencesService?: { close(): Promise<void> } | undefined,
  uniImageReferencesService?: { close(): Promise<void> } | undefined,
  soulImageGenerationService?: { close(): Promise<void> } | undefined,
  retainAuthOnCloseFailure = false,
  wanT2iImageGenerationService?: { close(): Promise<void> } | undefined,
  bananaInpaintImageGenerationService?: { close(): Promise<void> } | undefined,
  seedreamEditorImageReferencesLifecycle?: { close(): Promise<void> } | undefined,
  wanT2vVideosLifecycle?: { close(): Promise<void> } | undefined,
  elevenLabsTtsLifecycle?: { close(): Promise<void> } | undefined,
  ownerSunoGenerationLifecycle?: { close(): Promise<void> } | undefined,
  ownerLumaT2vLifecycle?: { close(): Promise<void> } | undefined,
  ownerHailuo01T2vLifecycle?: { close(): Promise<void> } | undefined,
  ownerHailuo01DirectorT2vLifecycle?: { close(): Promise<void> } | undefined,
  ownerHailuo23T2vLifecycle?: { close(): Promise<void> } | undefined,
  ownerVideo2AudioLifecycle?: { close(): Promise<void> } | undefined,
  ownerHailuo02T2vLifecycle?: { close(): Promise<void> } | undefined,
  ownerElevenLabsDialogueLifecycle?: { close(): Promise<void> } | undefined,
  ownerElevenLabsStsLifecycle?: { close(): Promise<void> } | undefined,
  ownerSeedance20T2vLifecycle?: { close(): Promise<void> } | undefined,
  ownerKlingT2vLifecycle?: { close(): Promise<void> } | undefined,
  ownerVeoT2vLifecycle?: { close(): Promise<void> } | undefined,
  ownerGrokT2vLifecycle?: { close(): Promise<void> } | undefined,
  ownerHailuoLiveT2vLifecycle?: { close(): Promise<void> } | undefined,
  ownerKlingI2vLifecycle?: { close(): Promise<void> } | undefined,
  ownerTopazAstraLifecycle?: { close(): Promise<void> } | undefined,
  ownerHailuo02I2vLifecycle?: { close(): Promise<void> } | undefined,
  ownerWan27R2vLifecycle?: { close(): Promise<void> } | undefined,
  ownerKlingKeyframesLifecycle?: { close(): Promise<void> } | undefined,
  ownerWan26I2vLifecycle?: { close(): Promise<void> } | undefined,
  ownerWan25I2vPreviewLifecycle?: { close(): Promise<void> } | undefined,
  ownerWan26R2vLifecycle?: { close(): Promise<void> } | undefined,
  ownerWan30FirstLastVideosLifecycle?: { close(): Promise<void> } | undefined,
  ownerWan30ReferenceVideosLifecycle?: { close(): Promise<void> } | undefined,
  ownerWan30OmniVideosLifecycle?: { close(): Promise<void> } | undefined,
  ownerWan30EditVideosLifecycle?: { close(): Promise<void> } | undefined,
  ownerTopazEnhanceLifecycle?: { close(): Promise<void> } | undefined,
  ownerFlux3VideosLifecycle?: { close(): Promise<void> } | undefined,
  ownerGrokV2vLifecycle?: { close(): Promise<void> } | undefined
): () => Promise<void> {
  if (soulImageGenerationService === undefined && imageService === undefined && grokService === undefined && soulShapeService === undefined &&
      soulStyleOptionsService === undefined && clarityUpscaleService === undefined && magnificUpscaleService === undefined &&
      kontextImageReferencesService === undefined && wanImageReferencesService === undefined &&
      standardImageReferencesService === undefined && runwayImageReferencesService === undefined &&
      seedreamImageReferencesService === undefined && fluxImageReferencesService === undefined &&
      ideogramImageReferencesService === undefined && grokT2iImageReferencesService === undefined &&
      uniImageReferencesService === undefined && wanT2iImageGenerationService === undefined &&
      bananaInpaintImageGenerationService === undefined && seedreamEditorImageReferencesLifecycle === undefined &&
      wanT2vVideosLifecycle === undefined && ownerWan30FirstLastVideosLifecycle === undefined && ownerWan30ReferenceVideosLifecycle === undefined && ownerWan30OmniVideosLifecycle === undefined && ownerWan30EditVideosLifecycle === undefined && ownerFlux3VideosLifecycle === undefined && ownerGrokV2vLifecycle === undefined && elevenLabsTtsLifecycle === undefined && ownerSunoGenerationLifecycle === undefined && ownerTopazAstraLifecycle === undefined && ownerTopazEnhanceLifecycle === undefined &&
      ownerLumaT2vLifecycle === undefined && ownerHailuo01T2vLifecycle === undefined && ownerHailuo01DirectorT2vLifecycle === undefined &&
      ownerHailuo23T2vLifecycle === undefined && ownerVideo2AudioLifecycle === undefined && ownerHailuo02T2vLifecycle === undefined && ownerElevenLabsDialogueLifecycle === undefined && ownerElevenLabsStsLifecycle === undefined && ownerSeedance20T2vLifecycle === undefined && ownerKlingT2vLifecycle === undefined && ownerVeoT2vLifecycle === undefined && ownerGrokT2vLifecycle === undefined && ownerHailuoLiveT2vLifecycle === undefined && ownerKlingI2vLifecycle === undefined && ownerHailuo02I2vLifecycle === undefined && ownerWan27R2vLifecycle === undefined && ownerKlingKeyframesLifecycle === undefined && ownerWan26I2vLifecycle === undefined && ownerWan25I2vPreviewLifecycle === undefined && ownerWan26R2vLifecycle === undefined) {
    throw new Error("OWNER_READ_SERVICE_REQUIRED");
  }
  return closeOwnerImageReferenceServiceOnTransportEof(
    transport,
    {
      async close() {
        const errors: unknown[] = [];
        for (const service of [soulImageGenerationService, wanT2iImageGenerationService, bananaInpaintImageGenerationService,
          seedreamEditorImageReferencesLifecycle, wanT2vVideosLifecycle, ownerWan30FirstLastVideosLifecycle, elevenLabsTtsLifecycle, ownerSunoGenerationLifecycle,
          ownerLumaT2vLifecycle, ownerHailuo01T2vLifecycle,
          ownerHailuo01DirectorT2vLifecycle, ownerHailuo23T2vLifecycle, ownerVideo2AudioLifecycle, ownerHailuo02T2vLifecycle, ownerElevenLabsDialogueLifecycle, ownerElevenLabsStsLifecycle, ownerSeedance20T2vLifecycle, ownerKlingT2vLifecycle, ownerVeoT2vLifecycle, ownerGrokT2vLifecycle, ownerHailuoLiveT2vLifecycle, ownerKlingI2vLifecycle, ownerTopazAstraLifecycle,
          ownerHailuo02I2vLifecycle, ownerWan27R2vLifecycle, ownerKlingKeyframesLifecycle, ownerWan26I2vLifecycle, ownerWan25I2vPreviewLifecycle, ownerWan26R2vLifecycle, imageService, grokService, soulShapeService, soulStyleOptionsService,
          clarityUpscaleService, magnificUpscaleService, kontextImageReferencesService, wanImageReferencesService,
          standardImageReferencesService, runwayImageReferencesService, seedreamImageReferencesService,
          fluxImageReferencesService, ideogramImageReferencesService, grokT2iImageReferencesService,
          uniImageReferencesService, ownerWan30ReferenceVideosLifecycle, ownerWan30OmniVideosLifecycle, ownerWan30EditVideosLifecycle, ownerTopazEnhanceLifecycle, ownerFlux3VideosLifecycle, ownerGrokV2vLifecycle]) {
          if (service === undefined) continue;
          try { await service.close(); } catch (error) { errors.push(error); }
        }
        if (retainAuthOnCloseFailure && errors.length > 0) {
          if (errors.length === 1) throw errors[0];
          throw new AggregateError(errors, "Owner service drain failed; the authentication profile remains open.");
        }
        if (errors.length === 1) throw errors[0];
        if (errors.length > 1) throw new AggregateError(errors, "Owner read services did not close cleanly.");
      }
    },
    closeAfter,
    input,
    retainAuthOnCloseFailure
  );
}

function combineOwnerServiceLifecycles(...values: readonly ({ close(): Promise<void> } | undefined)[]): { close(): Promise<void> } | undefined {
  const lifecycles = values.filter((value): value is { close(): Promise<void> } => value !== undefined);
  if (lifecycles.length === 0) return undefined;
  if (lifecycles.length === 1) return lifecycles[0];
  return Object.freeze({
    async close(): Promise<void> {
      const results = await Promise.allSettled(lifecycles.map((lifecycle) => lifecycle.close()));
      const errors = results.flatMap((result) => result.status === "rejected" ? [result.reason] : []);
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) throw new AggregateError(errors, "Owner service lifecycles did not close cleanly.");
    }
  });
}

function loadPinnedGenerationContractRegistry(): GenerationContractRegistry | GenerationContractRegistryV2 {
  const version = process.env.SYNTX_GENERATION_CONTRACT_VERSION;
  if (typeof version !== "string" || !CONTRACT_VERSION_PATTERN.test(version)) {
    throw new Error("A hash-pinned SYNTX_GENERATION_CONTRACT_VERSION is required for owner contract media.");
  }
  const schemaVersion = process.env.SYNTX_GENERATION_CONTRACT_SCHEMA_VERSION ?? "1.0.0";
  if (!CONTRACT_SCHEMA_VERSIONS.has(schemaVersion)) {
    throw new Error("SYNTX_GENERATION_CONTRACT_SCHEMA_VERSION must be exactly 1.0.0 or 2.0.0.");
  }
  return loadSelectedGenerationContractRegistry(version, schemaVersion);
}

function loadPinnedOwnerGrokImageReferenceProfiles() {
  const version = process.env.SYNTX_OWNER_GROK_REFERENCE_PROFILE_VERSION;
  if (typeof version !== "string" || !CONTRACT_VERSION_PATTERN.test(version)) {
    throw new Error("A hash-pinned SYNTX_OWNER_GROK_REFERENCE_PROFILE_VERSION is required when Grok image references are enabled.");
  }
  const selected = loadSelectedDiscoveryCatalog();
  return loadOwnerGrokImageReferenceProfileSetV1(version, selected.discoveryCatalog);
}

function loadDurableGenerationRegistryV2(): GenerationContractRegistryV2 | null {
  const version = process.env.SYNTX_GENERATION_CONTRACT_VERSION;
  const configuredSchemaVersion = process.env.SYNTX_GENERATION_CONTRACT_SCHEMA_VERSION;
  if (version === undefined) {
    if (configuredSchemaVersion !== undefined) {
      throw new Error("A V2 hash-pinned SYNTX_GENERATION_CONTRACT_VERSION is required when a schema version is supplied.");
    }
    return null;
  }
  if (!CONTRACT_VERSION_PATTERN.test(version)) {
    throw new Error("A hash-pinned SYNTX_GENERATION_CONTRACT_VERSION is required for durable owner generation.");
  }
  if (configuredSchemaVersion !== undefined && configuredSchemaVersion !== "2.0.0") {
    throw new Error("Durable owner generation requires SYNTX_GENERATION_CONTRACT_SCHEMA_VERSION 2.0.0.");
  }
  return loadSelectedGenerationContractRegistry(version, "2.0.0") as GenerationContractRegistryV2;
}

if (isMainModule(import.meta.url)) {
  runObservedOwnerStdioServer().catch((error: unknown) => {
    console.error("Failed to start the local owner SYNTX MCP server.");
    // Stable codes only (no messages, paths or config values); the HTTPS gateway relays this line to its journal.
    console.error(`OWNER_STDIO_STARTUP_FAILED ${remoteOwnerFailureDiagnostic(error)}`);
    process.exitCode = 1;
  });
}
