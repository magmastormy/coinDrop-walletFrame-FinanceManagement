const cryptoService = require('../services/cryptoService');

const DEFAULT_IDS = 'bitcoin,ethereum,binancecoin,ripple,cardano';
const MAX_IDS = 20;

// ids come straight from the query string and end up in the CoinGecko request and the cache key
const parseCryptoIds = (rawIds) => {
    const raw = rawIds === undefined ? DEFAULT_IDS : rawIds;
    if (typeof raw !== 'string') {
        return null;
    }

    const ids = [...new Set(raw.split(',').map(id => id.trim().toLowerCase()).filter(Boolean))].sort();
    if (ids.length === 0 || ids.length > MAX_IDS || !ids.every(id => /^[a-z0-9-]{1,64}$/.test(id))) {
        return null;
    }
    return ids;
};

const invalidIds = (res) => res.status(400).json({
    error_code: 'INVALID_CRYPTO_IDS',
    message: `ids must be a comma separated list of up to ${MAX_IDS} coin ids (letters, numbers and dashes)`
});

class CryptoController {
    static async getCryptoPrices(req, res) {
        try {
            const cryptoIds = parseCryptoIds(req.query.ids);
            if (!cryptoIds) {
                return invalidIds(res);
            }
            
            const { data, source } = await cryptoService.fetchCryptoPrices(cryptoIds);

            // Only fresh prices move the timestamp, cached ones keep the time they were fetched
            let lastUpdated = await cryptoService.getLastUpdated();
            if (source === 'live' || !lastUpdated) {
                await cryptoService.updateLastUpdated();
                lastUpdated = new Date();
            }
            
            res.json({
                data,
                lastUpdated,
                source
            });
        } catch (error) {
            res.status(500).json({
                error_code: 'CRYPTO_FETCH_FAILED',
                message: 'Failed to fetch cryptocurrency prices',
                details: error.message
            });
        }
    }

    static async refreshCryptoPrices(req, res) {
        try {
            const cryptoIds = parseCryptoIds(req.query.ids);
            if (!cryptoIds) {
                return invalidIds(res);
            }
            
            // Invalidate cache
            await cryptoService.invalidateCache(cryptoIds);
            
            // Fetch fresh data
            const { data, source } = await cryptoService.fetchCryptoPrices(cryptoIds);
            if (source === 'live') {
                await cryptoService.updateLastUpdated();
            }
            
            res.json({
                data,
                lastUpdated: new Date(),
                source
            });
        } catch (error) {
            res.status(500).json({
                error_code: 'CRYPTO_REFRESH_FAILED',
                message: 'Failed to refresh cryptocurrency prices',
                details: error.message
            });
        }
    }
}

module.exports = CryptoController;
