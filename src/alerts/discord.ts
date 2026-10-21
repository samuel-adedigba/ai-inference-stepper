// `packages/stepper/src/alerts/discord.ts

import { logger } from '../logging.js';
import axios from 'axios';
import { ProviderError } from '../providers/provider.interface.js';

const PROVIDER_ACTIONS: Record<string, string> = {
    AUTH: 'Check the deployed API key, account access and model permissions.',
    INVALID_REQUEST: 'Check the configured model, endpoint and request parameters against provider docs.',
    RATE_LIMIT: 'Check provider quota and rate limits; allow the fallback provider to run.',
    TIMEOUT: 'Check provider availability and latency before increasing timeouts.',
    UNAVAILABLE: 'Check provider service status and network connectivity.',
    INVALID_RESPONSE: 'Check response format and output schema compatibility.',
};

const DISCORD_WEBHOOK_URL = process.env.DISCORD_WEBHOOK_URL;

export interface DiscordAlert {
    title: string;
    message: string;
    severity: 'info' | 'warning' | 'critical';
    metadata?: Record<string, unknown>;
}

/**
 * Send alert to Discord webhook
 */
export async function sendDiscordAlert(alert: DiscordAlert): Promise<void> {
    if (!DISCORD_WEBHOOK_URL) {
        logger.debug('Discord webhook URL not configured, skipping alert');
        return;
    }

    const emoji = alert.severity === 'critical' ? '🚨' : alert.severity === 'warning' ? '⚠️' : 'ℹ️';
    const content = `${emoji} **${alert.title}**\n${alert.message}`;

    const embed = alert.metadata
        ? {
            embeds: [
                {
                    title: alert.title,
                    description: alert.message,
                    color: alert.severity === 'critical' ? 0xff0000 : alert.severity === 'warning' ? 0xffa500 : 0x00ff00,
                    fields: Object.entries(alert.metadata).map(([key, value]) => ({
                        name: key,
                        value: String(value),
                        inline: true,
                    })),
                    timestamp: new Date().toISOString(),
                },
            ],
        }
        : { content };

    try {
        const response = await axios({
            url: DISCORD_WEBHOOK_URL,
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            data: embed,
            timeout: 10_000,
            validateStatus: () => true,
        });

        if (response.status < 200 || response.status >= 300) {
            logger.warn({ status: response.status, errorCode: 'DISCORD_ALERT_HTTP_ERROR' }, 'Discord alert delivery failed');
            return;
        }
        logger.info({ status: response.status }, 'Discord alert delivered');
    } catch {
        logger.error({ errorCode: 'DISCORD_ALERT_ERROR' }, 'Failed to send Discord alert');
    }
}

/**
 * Send provider failure alert
 */
export async function alertProviderFailure(provider: string, errorCount: number, error?: unknown): Promise<void> {
    const errorCode = error instanceof ProviderError ? error.type : 'UNKNOWN';
    const upstreamStatus = error instanceof ProviderError ? error.status : undefined;
    const upstreamCode = error instanceof ProviderError ? error.upstreamCode : undefined;
    await sendDiscordAlert({
        title: 'AI Provider Failure',
        message: `Provider **${provider}** has failed ${errorCount} times (${errorCode}). ${PROVIDER_ACTIONS[errorCode] || 'Inspect the matching structured provider log; the cause is not yet classified.'}`,
        severity: errorCount >= 5 ? 'critical' : 'warning',
        metadata: { provider, errorCount, errorCode, ...(upstreamStatus ? { upstreamStatus } : {}), ...(upstreamCode ? { upstreamCode } : {}), timestamp: new Date().toISOString() },
    });
}

/**
 * Send circuit breaker alert
 */
export async function alertCircuitOpen(provider: string, _lastError?: unknown): Promise<void> {
    await sendDiscordAlert({
        title: 'Circuit Breaker Opened',
        message: `Circuit breaker for provider **${provider}** is now OPEN.`,
        severity: 'critical',
        metadata: { provider, timestamp: new Date().toISOString() },
    });
}
