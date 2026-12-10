const logger = require('../utils/logger');
const OpenAI = require('openai');

/**
 * AI client with a switchable provider.
 *
 * OpenRouter, Groq and NVIDIA (build.nvidia.com) all speak the OpenAI chat-completions protocol,
 * so one client covers them. Pick the provider and model with environment variables:
 *
 *   AI_PROVIDER=openrouter | groq | nvidia   (default: the first provider that has an API key)
 *   AI_MODEL=<model id>                      (optional, overrides the provider's default model)
 *   AI_FALLBACK=false                        (optional, stop trying other keyed providers on failure)
 *
 *   OPENROUTER_API_KEY / GROQ_API_KEY / NVIDIA_API_KEY
 *   OPENROUTER_MODEL / GROQ_MODEL / NVIDIA_MODEL   (optional per-provider model)
 *   OPENROUTER_BASE_URL / GROQ_BASE_URL / NVIDIA_BASE_URL   (optional, e.g. for a proxy)
 */
const PROVIDERS = {
    openrouter: {
        label: 'OpenRouter',
        keyEnv: 'OPENROUTER_API_KEY',
        modelEnv: 'OPENROUTER_MODEL',
        baseUrlEnv: 'OPENROUTER_BASE_URL',
        baseURL: 'https://openrouter.ai/api/v1',
        defaultModel: 'meta-llama/llama-3.3-70b-instruct',
        // OpenRouter uses these to attribute traffic to the app
        headers: () => ({
            'HTTP-Referer': process.env.AI_APP_URL || process.env.FRONTEND_URL || 'https://coindrop.app',
            'X-Title': process.env.AI_APP_NAME || 'CoinDrop'
        })
    },
    groq: {
        label: 'Groq',
        keyEnv: 'GROQ_API_KEY',
        modelEnv: 'GROQ_MODEL',
        baseUrlEnv: 'GROQ_BASE_URL',
        baseURL: 'https://api.groq.com/openai/v1',
        defaultModel: 'llama-3.3-70b-versatile'
    },
    nvidia: {
        label: 'NVIDIA',
        keyEnv: 'NVIDIA_API_KEY',
        modelEnv: 'NVIDIA_MODEL',
        baseUrlEnv: 'NVIDIA_BASE_URL',
        baseURL: 'https://integrate.api.nvidia.com/v1',
        defaultModel: 'meta/llama-3.3-70b-instruct'
    }
};

// Order used when AI_PROVIDER is not set and when choosing fallbacks
const PROVIDER_ORDER = ['openrouter', 'groq', 'nvidia'];

const hasKey = (name) => Boolean(process.env[PROVIDERS[name].keyEnv]);

/**
 * Providers to try for a request, best first: the selected one, then any other that has a key.
 * @returns {string[]} Provider names
 */
function getProviderChain() {
    const requested = (process.env.AI_PROVIDER || '').trim().toLowerCase();
    if (requested && !PROVIDERS[requested]) {
        throw new Error(`[aiClient] Unknown AI_PROVIDER "${requested}". Use one of: ${PROVIDER_ORDER.join(', ')}.`);
    }

    const keyed = PROVIDER_ORDER.filter(hasKey);
    const primary = requested || keyed[0];
    if (!primary) {
        throw new Error(`[aiClient] No AI provider configured. Set one of ${PROVIDER_ORDER.map(name => PROVIDERS[name].keyEnv).join(', ')}.`);
    }
    if (!hasKey(primary)) {
        throw new Error(`[aiClient] AI_PROVIDER is "${primary}" but ${PROVIDERS[primary].keyEnv} is not set.`);
    }

    const fallbacksEnabled = String(process.env.AI_FALLBACK || 'true').toLowerCase() !== 'false';
    return fallbacksEnabled ? [primary, ...keyed.filter(name => name !== primary)] : [primary];
}

function getModel(name) {
    const provider = PROVIDERS[name];
    // AI_MODEL only applies to the provider it was chosen for; a fallback provider uses its own model
    const primary = (process.env.AI_PROVIDER || '').trim().toLowerCase() || PROVIDER_ORDER.find(hasKey);
    if (process.env.AI_MODEL && name === primary) return process.env.AI_MODEL;
    return process.env[provider.modelEnv] || provider.defaultModel;
}

// Clients are built lazily so a missing key never crashes the app at boot
const clients = new Map();
function getClient(name) {
    const provider = PROVIDERS[name];
    const apiKey = process.env[provider.keyEnv];
    const baseURL = process.env[provider.baseUrlEnv] || provider.baseURL;
    const cacheKey = `${name}|${baseURL}|${apiKey}`;
    if (!clients.has(cacheKey)) {
        clients.set(cacheKey, new OpenAI({
            apiKey,
            baseURL,
            defaultHeaders: provider.headers ? provider.headers() : undefined,
            maxRetries: 0 // retries are handled by falling back to another provider
        }));
    }
    return clients.get(cacheKey);
}

// One circuit breaker per provider, so one provider being down does not block the others
function createCircuitBreaker(name) {
    return {
        state: 'CLOSED',
        failureCount: 0,
        lastFailureTime: 0,
        failureThreshold: 3,
        resetTimeout: 30000,

        recordFailure() {
            this.failureCount++;
            this.lastFailureTime = Date.now();
            if (this.failureCount >= this.failureThreshold && this.state !== 'OPEN') {
                logger.debug(`[aiClient] ${name} circuit breaker opened after ${this.failureCount} failures`);
                this.state = 'OPEN';
            }
        },

        recordSuccess() {
            this.failureCount = 0;
            this.state = 'CLOSED';
        },

        isOpen() {
            if (this.state === 'OPEN') {
                if (Date.now() - this.lastFailureTime > this.resetTimeout) {
                    logger.debug(`[aiClient] ${name} circuit breaker transitioning to HALF_OPEN state`);
                    this.state = 'HALF_OPEN';
                    return false;
                }
                return true;
            }
            return false;
        }
    };
}
const breakers = Object.fromEntries(PROVIDER_ORDER.map(name => [name, createCircuitBreaker(name)]));

/**
 * Sanitize text to remove invalid Unicode characters
 */
function sanitizeUnicode(text) {
    if (typeof text !== 'string') return text;
    return text.replace(/[\uD800-\uDBFF][^\uDC00-\uDFFF]|[^\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDBFF]$|^[\uDC00-\uDFFF]/g, '�')
        .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');
}

async function sendToProvider(name, messages, timeoutMs) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const completion = await getClient(name).chat.completions.create({
            model: getModel(name),
            messages,
            temperature: 0.2,
            top_p: 0.7,
            max_tokens: 1024,
            stream: false
        }, { signal: controller.signal });

        const response = completion.choices[0]?.message?.content;
        if (!response) {
            throw new Error('Empty response from AI service');
        }
        return response;
    } catch (err) {
        if (err.name === 'AbortError' || /aborted|timed? ?out/i.test(err.message)) {
            const timeoutError = new Error(`AI service timeout after ${timeoutMs}ms`);
            timeoutError.providerFailure = true;
            throw timeoutError;
        }
        if (err.status === 401 || err.status === 403) {
            const authError = new Error('AI service authentication error');
            authError.providerFailure = true;
            throw authError;
        }
        const wrapped = new Error(`AI service error: ${err.message}`);
        wrapped.providerFailure = true;
        throw wrapped;
    } finally {
        clearTimeout(timeout);
    }
}

/**
 * Sends messages to the configured AI provider and returns the response.
 * If the provider fails and other providers have API keys, they are tried in turn.
 * @param {Array} messages - Array of message objects { role, content }
 * @param {Object} [options] - Optional settings
 * @param {number} [options.timeoutMs=30000] - Timeout in milliseconds for each provider attempt
 * @returns {Promise<string>} - AI response content
 */
async function send(messages, { timeoutMs = 30000 } = {}) {
    const chain = getProviderChain();

    const sanitizedMessages = messages.map(msg => ({
        role: msg.role,
        content: sanitizeUnicode(msg.content || '')
    }));

    let lastError = null;
    let skippedForBreaker = 0;

    for (const name of chain) {
        const breaker = breakers[name];
        if (breaker.isOpen()) {
            logger.debug(`[aiClient] ${name} circuit breaker is open, skipping`);
            skippedForBreaker++;
            continue;
        }

        try {
            const response = await sendToProvider(name, sanitizedMessages, timeoutMs);
            breaker.recordSuccess();
            return response;
        } catch (err) {
            breaker.recordFailure();
            lastError = err;
            logger.warn(`[aiClient] ${PROVIDERS[name].label} request failed: ${err.message}`);
        }
    }

    if (!lastError && skippedForBreaker > 0) {
        throw new Error('AI service is temporarily unavailable due to multiple failures. Please try again later.');
    }
    throw lastError;
}

/**
 * Describe the active configuration without exposing keys (used by health checks)
 * @returns {{configured: boolean, provider: string|null, model: string|null, fallbacks: string[]}}
 */
function getProviderInfo() {
    try {
        const [primary, ...fallbacks] = getProviderChain();
        return { configured: true, provider: primary, model: getModel(primary), fallbacks };
    } catch (error) {
        return { configured: false, provider: null, model: null, fallbacks: [], error: error.message };
    }
}

module.exports = { send, getProviderInfo, PROVIDERS };
