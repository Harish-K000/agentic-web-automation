/**
 * AWS Bedrock Provider — three auth modes
 *
 * A. Bedrock API key (bearer token) — modern, simplest:
 *      AWS_BEARER_TOKEN_BEDROCK  (sent as `Authorization: Bearer <token>`)
 *      AWS_REGION                (default us-east-1)
 *      BEDROCK_MODEL             (default below)
 *    NOTE: Bedrock API keys are REGION-SCOPED — AWS_REGION must match the
 *    region where the key was generated. Short-term keys last up to 12h.
 *    See https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys.html
 *
 * B. Temporary IAM credentials (STS):
 *      AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY + AWS_SESSION_TOKEN
 *
 * C. Long-term IAM credentials:
 *      AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY
 *
 * Region defaults to us-east-1 (AWS_REGION). Model defaults below (BEDROCK_MODEL);
 * the local runner --model flag overrides it via callLLM(params.model).
 *
 * Usage:
 *   AWS_BEARER_TOKEN_BEDROCK="..." AWS_REGION="us-east-1" node dist/cli.js
 *   AWS_ACCESS_KEY_ID="AKIA..." AWS_SECRET_ACCESS_KEY="..." AWS_SESSION_TOKEN="..." npm run dev
 */
import type { CallLLMParams, LLMResponse, Message } from "./client.js";
import type { Capabilities } from "./capabilities.js";
/**
 * Bedrock capability flags — Claude (vision-capable via Converse image blocks).
 */
export declare const BEDROCK_CAPABILITIES: Capabilities;
/** How image bytes are encoded for a given transport. */
export type ImageMode = "base64" | "bytes";
export type BedrockAuthMode = "bearer" | "iam" | "none";
/**
 * Determine which Bedrock auth mode is configured.
 * Bearer token takes precedence (it works without IAM env vars).
 */
export declare function getBedrockAuthMode(): BedrockAuthMode;
export declare function isBedrockConfigured(): boolean;
export declare function getBedrockRegion(): string;
export declare function getBedrockModel(override?: string): string;
/** Build the Bedrock runtime Converse endpoint URL for the bearer-token path. */
export declare function buildBearerConverseUrl(region: string, model: string): string;
/**
 * Build IAM credentials object for the BedrockRuntimeClient. Includes
 * sessionToken when AWS_SESSION_TOKEN is set (temporary / STS credentials).
 */
export declare function buildIamCredentials(): {
    accessKeyId: string;
    secretAccessKey: string;
    sessionToken?: string;
};
export declare function convertMessages(messages: Message[], imageMode?: ImageMode): any[];
/** Parse a Bedrock Converse API response body → internal LLMResponse. */
export declare function parseConverseResponse(data: any, model: string, onText?: (chunk: string) => void): LLMResponse;
type FetchLike = (url: string, init: any) => Promise<{
    ok: boolean;
    status: number;
    statusText?: string;
    text: () => Promise<string>;
    json: () => Promise<any>;
}>;
/**
 * Call Bedrock via the runtime Converse REST endpoint using a Bedrock API key
 * (format: `bedrock-api-key-<base64>`). The full key is passed directly in the
 * Authorization header — this is the correct usage. Keys embed STS temporary
 * credentials and typically expire in ~1h; generate a new key from the AWS
 * console if you receive 403 "Authentication failed".
 */
export declare function callBedrockWithBearer(params: CallLLMParams, token: string, fetchImpl?: FetchLike): Promise<LLMResponse>;
export declare function callBedrockLLM(params: CallLLMParams): Promise<LLMResponse>;
export {};
