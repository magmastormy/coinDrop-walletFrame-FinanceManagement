import { logError } from '../utils/logger';

import axiosInstance from '../api/userAxios';

class AutoCategorizeService {
    constructor() {
        this.baseURL = '/categories';
        this.transactionPatterns = new Map();
    }

    async initializePatterns() {
        try {
            // One entry per category: { _id, name, patterns: [{ pattern, confidence }] }
            const response = await axiosInstance.get(`${this.baseURL}/patterns`);
            const patterns = new Map();
            (Array.isArray(response) ? response : []).forEach(category => {
                (category.patterns || []).forEach(({ pattern }) => {
                    if (pattern) patterns.set(pattern, { _id: category._id, name: category.name });
                });
            });
            this.transactionPatterns = patterns;
        } catch (error) {
            logError('Failed to initialize categorization patterns:', error);
        }
    }

    async suggestCategory(transaction) {
        try {
            const response = await axiosInstance.post(`${this.baseURL}/auto-categorize/suggest`, {
                description: transaction.description,
                amount: transaction.amount,
                merchant: transaction.merchant
            });
            return response;
        } catch (error) {
            logError('Failed to get category suggestion:', error);
            return null;
        }
    }

    // transactions: [{ description, amount, category }] where category is the chosen category id
    async trainModel(transactions) {
        try {
            await axiosInstance.post(`${this.baseURL}/auto-categorize/train`, { transactions });
        } catch (error) {
            logError('Failed to train categorization model:', error);
        }
    }

    // Moves the given transactions into one category
    async batchCategorize(transactionIds, categoryId) {
        try {
            const response = await axiosInstance.post(`${this.baseURL}/auto-categorize/batch`, {
                transactionIds,
                categoryId
            });
            return response;
        } catch (error) {
            logError('Failed to batch categorize transactions:', error);
            return null;
        }
    }

    // Local pattern matching for quick categorization
    findMatchingPattern(description) {
        for (const [pattern, category] of this.transactionPatterns) {
            if (description.toLowerCase().includes(pattern.toLowerCase())) {
                return category;
            }
        }
        return null;
    }
}

export default new AutoCategorizeService();
