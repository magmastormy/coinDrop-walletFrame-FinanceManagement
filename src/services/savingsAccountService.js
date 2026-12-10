import { logError } from '../utils/logger';

import axiosInstance from '../api/userAxios';
const API_URL = '/saving-accounts';

export const savingsAccountService = {
    createSavingsAccount: async accountData => {
        const response = await axiosInstance.post(API_URL, accountData);
        return response;
    },

    getSavingsAccount: async accountId => {
        try {
            const response = await axiosInstance.get(`${API_URL}/account/${accountId}`);
            return response;
        } catch (error) {
            if (error.response?.status === 404) {
                return null;
            }
            throw error;
        }
    },

    getUserSavingsAccounts: async () => {
        const response = await axiosInstance.get(API_URL);
        return Array.isArray(response) ? response : [];
    },

    updateSavingsAccount: async (accountId, updateData) => {
        const response = await axiosInstance.put(`${API_URL}/${accountId}`, updateData);
        return response;
    },

    updateTransaction: async (transactionId, updateData) => {
        const response = await axiosInstance.put(`${API_URL}/transactions/${transactionId}`, updateData);
        return response;
    },

    deleteSavingsAccount: async (accountId, transferToWalletId = null) => {
        const response = await axiosInstance.delete(`${API_URL}/${accountId}`, {
            data: transferToWalletId ? { transferToWalletId } : {}
        });

        return {
            success: true,
            ...response
        };
    },

    transferFunds: async ({ accountId, walletId, amount, direction = 'deposit', description = 'Savings transfer' }) => {
        // Validate inputs
        if (!accountId || typeof accountId !== 'string') {
            throw new Error('Valid account ID is required');
        }
        
        if (!walletId || typeof walletId !== 'string') {
            throw new Error('Valid wallet ID is required');
        }
        
        const numAmount = parseFloat(amount);
        if (isNaN(numAmount) || numAmount <= 0) {
            throw new Error('Valid positive amount is required');
        }

        try {
            const endpoint = direction === 'withdraw'
                ? `${API_URL}/${accountId}/withdraw`
                : `${API_URL}/${accountId}/deposit`;
            
            const response = await axiosInstance.post(endpoint, {
                walletId,
                amount: numAmount,
                description
            });

            return response;
        } catch (error) {
            logError(`Transfer ${direction} failed:`, error);
            throw error;
        }
    },

    depositToSavings: async ({ accountId, walletId, amount }) => {
        // Validate inputs
        if (!accountId || typeof accountId !== 'string') {
            throw new Error('Valid account ID is required');
        }
        
        if (!walletId || typeof walletId !== 'string') {
            throw new Error('Valid wallet ID is required');
        }

        const numAmount = parseFloat(amount);
        if (isNaN(numAmount) || numAmount <= 0) {
            throw new Error('Valid positive amount is required');
        }

        try {
            const response = await axiosInstance.post(`${API_URL}/${accountId}/deposit`, {
                walletId,
                amount: numAmount,
                description: 'Wallet to savings transfer'
            });

            return response;
        } catch (error) {
            logError('Deposit to savings failed:', error);
            throw error;
        }
    },

    withdrawFromSavings: async ({ accountId, walletId, amount }) => {
        // Validate inputs
        if (!accountId || typeof accountId !== 'string') {
            throw new Error('Valid account ID is required');
        }
        
        if (!walletId || typeof walletId !== 'string') {
            throw new Error('Valid wallet ID is required');
        }

        const numAmount = parseFloat(amount);
        if (isNaN(numAmount) || numAmount <= 0) {
            throw new Error('Valid positive amount is required');
        }

        try {
            const response = await axiosInstance.post(`${API_URL}/${accountId}/withdraw`, {
                walletId,
                amount: numAmount,
                description: 'Savings to wallet transfer'
            });

            return response;
        } catch (error) {
            logError('Withdraw from savings failed:', error);
            throw error;
        }
    },

    transferBetweenSavings: async ({ fromAccountId, toAccountId, amount }) => {
        const response = await axiosInstance.post(`${API_URL}/transfer-between-accounts`, {
            fromAccountId,
            toAccountId,
            amount: parseFloat(amount)
        });

        return response;
    },


    getSavingsTransactions: async () => {
        const response = await axiosInstance.get(`${API_URL}/transactions`);
        return Array.isArray(response) ? response : [];
    },








};

export default savingsAccountService;
