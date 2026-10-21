import { ProviderAdapter, ProviderError, InvalidResponseError, TimeoutError, RateLimitError, AuthError, ProviderUnavailableError } from './provider.interface.js';
import { ProviderErrorType, StepperRequest } from '../types.js';
import { safeRequest, isAuthError, isRateLimitError, RequestError } from '../utils/safeRequest.js';
import { parseProviderOutput } from '../validation/providerOutput.js';
import { renderProviderPrompt } from '../prompt/renderPrompt.js';
import { logger } from '../logging.js';

function redactUrl(value: string): string {
    return value.replace(/([?&](?:key|api_key|token)=)[^&]+/gi, '$1[REDACTED]');
}

/**
 * Provider-specific configuration
 */
export interface ProviderSpec {
    name: string;
    baseUrl: string;
    endpoint: string;
    apiKeyEnvVar?: string;
    buildHeaders: (apiKey?: string) => Record<string, string>;
    buildBody: (prompt: string, model?: string) => unknown;
    parseResponse: (data: unknown) => string;
    defaultModel?: string;
    useSimplePrompt?: boolean;
}

/**
 * Unified AI Provider Adapter
 * Handles multiple AI providers with a single implementation
 */
export class UnifiedProviderAdapter implements ProviderAdapter {
    readonly name: string;
    private spec: ProviderSpec;
    private apiKey?: string;
    private baseUrl?: string;
    private model?: string;
    private timeout: number;

    constructor(spec: ProviderSpec, options?: { apiKey?: string; model?: string; timeout?: number; baseUrl?: string }) {
        this.name = spec.name;
        this.spec = spec;
        this.timeout = options?.timeout || 15000;
        this.model = options?.model || spec.defaultModel;
        this.baseUrl = options?.baseUrl || spec.baseUrl;

        // Get API key from options or environment
        if (options?.apiKey) {
            this.apiKey = options.apiKey;
        } else if (spec.apiKeyEnvVar) {
            this.apiKey = process.env[spec.apiKeyEnvVar];
            if (!this.apiKey) {
                logger.warn({ provider: this.name, envVar: spec.apiKeyEnvVar }, 'API key not found in environment');
            }
        }
    }

    async call(request: StepperRequest<unknown, unknown>): Promise<unknown> {
        // Prompt rendering is centralized in prompt/renderPrompt to keep provider
        // adapters focused on transport-level concerns only.
        const prompt = renderProviderPrompt(request, {
            providerName: this.spec.name,
            useSimplePrompt: this.spec.useSimplePrompt,
        });

        // Replace {model} placeholder in endpoint
        const actualEndpoint = this.spec.endpoint.replace('{model}', this.model || '');
        
        const url = `${this.baseUrl}${actualEndpoint}`;
        const headers = this.spec.buildHeaders(this.apiKey);
        const body = this.spec.buildBody(prompt, this.model);

        logger.info({
            provider: this.name,
            model: this.model,
            endpoint: redactUrl(actualEndpoint),
            promptLength: prompt.length,
            timestamp: new Date().toISOString()
        }, `🤖 [${this.name}] Starting AI processing...`);

        const startTime = Date.now();

        try {
            const result = await safeRequest(url, {
                method: 'POST',
                headers,
                data: body,
                timeout: this.timeout,
            });

            const processingTime = Date.now() - startTime;
            const responseText = this.spec.parseResponse(result.data);
            
            logger.info({
                provider: this.name,
                processingTimeMs: processingTime,
                responseLength: responseText?.length || 0
            }, `✅ [${this.name}] AI response received in ${processingTime}ms`);

            if (!responseText) {
                throw new InvalidResponseError('Provider response missing expected content');
            }

            // Parse and validate
            logger.info({ provider: this.name }, `🔍 [${this.name}] Validating AI response...`);

            const validation = parseProviderOutput(request, responseText);
            if (!validation.valid) {
                logger.warn({
                    provider: this.name,
                    errorCode: ProviderErrorType.InvalidResponse,
                    responseLength: responseText.length,
                    isHtmlResponse: responseText.trim().startsWith('<')
                }, `❌ [${this.name}] Validation failed: ${validation.error}`);
                
                // If it looks like an HTML error response, provide more specific error
                if (responseText.trim().startsWith('<')) {
                    throw new InvalidResponseError(`Provider returned HTML error page instead of JSON. This usually indicates an authentication issue, API key problem, or service outage. Check your API key configuration and provider status.`);
                }
                
                throw new InvalidResponseError(`Validation failed: ${validation.error}`);
            }

            logger.info({
                provider: this.name,
                totalTimeMs: Date.now() - startTime,
                outputType: typeof validation.result,
            }, `✨ [${this.name}] Generation completed successfully`);

            return validation.result;
        } catch (error) {
            const mapped = this.mapError(error);
            if (error instanceof RequestError) mapped.upstreamCode = error.providerCode || error.code;
            throw mapped;
        }
    }

    private mapError(error: unknown): ProviderError {
        if (error instanceof ProviderError) {
            return error;
        }

        if (error instanceof RequestError) {
            if (isAuthError(error)) {
                return new AuthError(error.message, error.status);
            }
            if (isRateLimitError(error)) {
                return new RateLimitError(error.message, error.retryAfter);
            }
            if (error.code === 'TIMEOUT' || error.status === 408) {
                return new TimeoutError(error.message);
            }
            if (error.status && error.status >= 500) {
                return new ProviderUnavailableError(error.message, error.status);
            }
            if (error.status && error.status >= 400) {
                logger.warn({
                    provider: this.name,
                    errorCode: ProviderErrorType.InvalidRequest,
                    upstreamStatus: error.status,
                    upstreamCode: error.code,
                }, 'Provider rejected request');
                return new ProviderError(error.message, ProviderErrorType.InvalidRequest, error.status);
            }
        }

        logger.error({
            provider: this.name,
            errorCode: ProviderErrorType.Unknown,
            ...(error instanceof RequestError ? { upstreamCode: error.code } : {}),
        }, 'Unexpected provider error');
        return new ProviderError('Unexpected error', ProviderErrorType.Unknown);
    }
}
