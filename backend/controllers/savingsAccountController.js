const logger = require('../utils/logger');

const SavingsAccount = require('../models/SavingsAccount');
const Wallet = require('../models/Wallet');
const Transaction = require('../models/Transaction');
const Category = require('../models/Category');
const mongoose = require('mongoose');
const { ObjectId } = mongoose.Types;
const { getAuthenticatedUserId } = require('../utils/authUser');
const { startTransactionSession } = require('../utils/transactionSupport');
const isDev = process.env.NODE_ENV !== 'production';

class SavingsAccountController {
    static async createSavingsAccount(req, res) {
        try {
            const userId = getAuthenticatedUserId(req);

            const { name, initialBalance, automation } = req.body;
            const normalizedName = typeof name === 'string' ? name.trim() : '';
            const numericInitialBalance = Number(initialBalance);

            if (!normalizedName) {
                return res.status(400).json({ error: 'Savings account name is required.' });
            }

            if (!Number.isFinite(numericInitialBalance) || numericInitialBalance < 0) {
                return res.status(400).json({ error: 'Initial balance must be a number greater than or equal to zero.' });
            }
            if (isDev) logger.debug('[SavingsAccountController - createSavingsAccount] Creating new savings account');

            const savingsAccount = new SavingsAccount({
                userId: userId,
                name: normalizedName,
                balance: numericInitialBalance,
                automation
            });
            await savingsAccount.save();
            res.status(201).json(savingsAccount);
        } catch (error) {
            res.status(400).json({ error: '[SavingsAccountController - createSavingsAccount] Failed to create savings account', details: error.message });
        }
    }

    static async transferToSavings(req, res) {
        try {
            const { amount, walletId, accountId } = req.body;
            const userId = getAuthenticatedUserId(req);
            const numericAmount = Number(amount);

            if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
                return res.status(400).json({ error: 'Amount must be a positive number' });
            }

            if (!ObjectId.isValid(walletId)) {
                return res.status(400).json({ error: 'Invalid wallet ID format' });
            }

            if (accountId && !ObjectId.isValid(accountId)) {
                return res.status(400).json({ error: 'Invalid savings account ID format' });
            }

            const savingsAccountQuery = accountId 
                ? { _id: accountId, userId: userId, isActive: true }
                : { userId: userId, isActive: true };
            const savingsAccount = await SavingsAccount.findOne(savingsAccountQuery).select('_id');

            if (!savingsAccount) {
                return res.status(404).json({ error: 'Savings account not found' });
            }

            // The debit only applies while the wallet still covers it, so concurrent transfers cannot overdraw it
            const debited = await Wallet.findOneAndUpdate(
                { _id: walletId, userId: userId, isActive: true, balance: { $gte: numericAmount } },
                { $inc: { balance: -numericAmount } }
            );

            if (!debited) {
                const walletExists = await Wallet.exists({ _id: walletId, userId: userId, isActive: true });
                return walletExists
                    ? res.status(400).json({ error: 'Insufficient funds in wallet' })
                    : res.status(404).json({ error: 'Wallet not found' });
            }

            const credited = await SavingsAccount.findOneAndUpdate(
                { _id: savingsAccount._id, userId: userId, isActive: true },
                { $inc: { balance: numericAmount } },
                { new: true }
            );

            if (!credited) {
                await Wallet.updateOne({ _id: walletId, userId: userId }, { $inc: { balance: numericAmount } });
                return res.status(404).json({ error: 'Savings account not found' });
            }

            res.json({ message: 'Transfer successful', savingsAccount: credited });
        } catch (error) {
            res.status(500).json({ error: 'Transfer failed', details: error.message });
        }
    }

    static async getUserSavingsAccounts(req, res) {
        try {
            const userId = getAuthenticatedUserId(req);
            // Only return active (not deleted) accounts
            const accounts = await SavingsAccount.find({ userId: userId, isActive: true });
            res.json(accounts);
        } catch (error) {
            if (isDev) logger.error(`[SavingsAccountController - getUserSavingsAccounts] ${error.message}`);
            res.status(500).json({ error: 'Failed to get savings accounts' });
        }
    }

    static async getSavingsAccountById(req, res) {
        try {
            const userId = getAuthenticatedUserId(req);
            const { id } = req.params;

            if (!ObjectId.isValid(id)) {
                return res.status(400).json({ error: 'Invalid savings account ID format' });
            }

            const account = await SavingsAccount.findOne({
                _id: id,
                userId,
                isActive: true
            });

            if (!account) {
                return res.status(404).json({ error: 'Savings account not found' });
            }

            return res.json(account);
        } catch (error) {
            return res.status(500).json({
                error: 'Failed to retrieve savings account'
            });
        }
    }

    static async deleteSavingsAccount(req, res) {
        let session = null;
        let targetWalletId = null;
        let operationId = new ObjectId().toString(); // Unique ID for tracking this operation
        // What has been changed so far, so a failure without a transaction session can be undone
        let claimedAccount = null;
        let creditedWallet = null;
        
        try {
            if (isDev) logger.debug(`[SavingsAccountController - deleteSavingsAccount][${operationId}] Starting deletion process`);
            
            // Start a MongoDB session for transaction (null on a standalone server)
            session = await startTransactionSession();
            const sessionOptions = session ? { session } : {};
            
            // Get parameters from request
            const { id } = req.params;
            const { transferToWalletId } = req.body || {};
            const userId = getAuthenticatedUserId(req);
            
            if (!userId) {
                throw new Error('User ID is required');
            }
            
            // Convert IDs to ObjectId format if they're not already
            const userObjectId = typeof userId === 'string' ? new ObjectId(userId) : userId;
            
            // Validate MongoDB ObjectId for account ID
            if (!ObjectId.isValid(id)) {
                logger.error(`[SavingsAccountController - deleteSavingsAccount][${operationId}] Invalid ObjectId format for account: ${id}`);
                throw new Error('Invalid savings account ID format');
            }
            
            // If transferToWalletId is provided, validate it as well
            if (transferToWalletId && !ObjectId.isValid(transferToWalletId)) {
                logger.error(`[SavingsAccountController - deleteSavingsAccount][${operationId}] Invalid wallet ObjectId format: ${transferToWalletId}`);
                throw new Error('Invalid wallet ID format');
            }
            
            if (isDev) logger.debug(`[SavingsAccountController - deleteSavingsAccount][${operationId}] Deleting account ${id} with transfer to wallet ${transferToWalletId || 'none'}`);
            
            // Close the account in one atomic step. The document it returns holds the balance that
            // has to move, so a deposit landing mid-delete cannot be lost
            const savingsAccount = await SavingsAccount.findOneAndUpdate(
                { _id: id, userId: userObjectId, isActive: true },
                { $set: { isActive: false, balance: 0, deletedAt: new Date() } },
                { new: false, ...sessionOptions }
            );
            
            if (!savingsAccount) {
                const alreadyDeleted = await SavingsAccount.exists({ _id: id, userId: userObjectId, isActive: false });
                if (alreadyDeleted) {
                    if (isDev) logger.debug(`[SavingsAccountController - deleteSavingsAccount][${operationId}] Account ${id} is already deleted`);
                    throw new Error('Account is already deleted');
                }
                logger.error(`[SavingsAccountController - deleteSavingsAccount][${operationId}] Savings account not found: ${id}`);
                throw new Error('Savings account not found');
            }
            claimedAccount = savingsAccount;
            
            const remainingBalance = parseFloat((Number(savingsAccount.balance || 0)).toFixed(2));
            const accountName = savingsAccount.name;
            
            if (isDev) logger.debug(`[SavingsAccountController - deleteSavingsAccount][${operationId}] Found account with balance: ${remainingBalance}`);
            
            // If account has balance, transfer it
            if (remainingBalance > 0) {
                // Find or create a category for account closure
                let accountClosureCategory = await Category.findOne({
                    userId: userObjectId,
                    name: "Account Closure"
                }).session(session);

                if (!accountClosureCategory) {
                    // Find any category to use as fallback
                    const anyCategory = await Category.findOne({
                        userId: userObjectId
                    }).session(session);
                    
                    if (anyCategory) {
                        accountClosureCategory = anyCategory;
                    } else {
                        // If no categories exist, create an Account Closure category
                        const newCategory = new Category({
                            userId: userObjectId,
                            name: "Account Closure",
                            type: 'income',
                            description: "Funds from closed accounts"
                        });
                        accountClosureCategory = await newCategory.save(sessionOptions);
                    }
                }
                
                // Determine where to transfer the money
                let targetWallet = null;
                
                if (transferToWalletId) {
                    // Transfer to specified wallet
                    targetWallet = await Wallet.findOne({ 
                        _id: transferToWalletId, 
                        userId: userObjectId,
                        isActive: true
                    }).session(session);
                    
                    if (!targetWallet) {
                        logger.error(`[SavingsAccountController - deleteSavingsAccount][${operationId}] Target wallet not found: ${transferToWalletId}`);
                        throw new Error('Target wallet not found or does not belong to you');
                    }
                    
                    if (isDev) logger.debug(`[SavingsAccountController - deleteSavingsAccount][${operationId}] Wallet found, current balance: ${targetWallet.balance}`);
                } else {
                    // No wallet specified, find or create a system wallet
                    try {
                        const systemWalletUtil = require('../utils/systemWalletUtil');
                        // 0: the balance is credited below, and the util would credit it a second time
                        targetWallet = await systemWalletUtil.findOrCreateTargetWallet(
                            userObjectId, 
                            null, // No wallet to exclude
                            0,
                            session
                        );
                    } catch (walletError) {
                        logger.error(`[SavingsAccountController - deleteSavingsAccount][${operationId}] Error creating system wallet:`, walletError);
                        throw new Error(`Failed to create system wallet: ${walletError.message}`);
                    }
                }
                
                // Ensure target wallet exists
                if (!targetWallet) {
                    logger.error(`[SavingsAccountController - deleteSavingsAccount][${operationId}] No valid wallet found`);
                    throw new Error('Could not find or create a wallet to transfer funds to');
                }
                
                // Store the target wallet ID for the response
                targetWalletId = targetWallet._id;
                
                // Credit the target wallet
                await Wallet.updateOne({ _id: targetWallet._id, userId: userObjectId }, { $inc: { balance: remainingBalance } }, sessionOptions);
                creditedWallet = { id: targetWallet._id, amount: remainingBalance };
                
                if (isDev) logger.debug(`[SavingsAccountController - deleteSavingsAccount][${operationId}] Wallet ${targetWallet._id} credited with ${remainingBalance}`);
                
                // Record the transaction (the schema stores the category as categoryId)
                const transaction = new Transaction({
                    userId: userObjectId,
                    amount: remainingBalance,
                    type: 'transfer',
                    categoryId: accountClosureCategory._id,
                    description: `Transferred from deleted savings account: ${accountName}`,
                    walletId: targetWallet._id,
                    date: new Date(),
                });
                
                await transaction.save(sessionOptions);
                
                if (isDev) logger.debug(`[SavingsAccountController - deleteSavingsAccount][${operationId}] Transaction recorded for ${remainingBalance}`);
            }
            
            // Commit the transaction
            if (session) {
                await session.commitTransaction();
            }
            if (isDev) logger.debug(`[SavingsAccountController - deleteSavingsAccount][${operationId}] Transaction committed successfully`);
            
            // Send success response
            return res.json({
                message: 'Savings account deleted successfully',
                accountId: id,
                accountName: accountName,
                transferredAmount: remainingBalance,
                transferredTo: targetWalletId,
                operationId: operationId
            });
        } catch (error) {
            logger.error(`[SavingsAccountController - deleteSavingsAccount][${operationId}] ${error.message}`);
            
            // Ensure transaction is aborted and session is ended
            if (session) {
                try {
                    await session.abortTransaction();
                    if (isDev) logger.debug(`[SavingsAccountController - deleteSavingsAccount][${operationId}] Transaction aborted`);
                } catch (sessionError) {
                    logger.error(`[SavingsAccountController - deleteSavingsAccount][${operationId}] Error aborting transaction: ${sessionError.message}`);
                }
            } else {
                // No transaction to roll back, so undo the steps that already happened
                try {
                    if (creditedWallet) {
                        await Wallet.updateOne({ _id: creditedWallet.id }, { $inc: { balance: -creditedWallet.amount } });
                    }
                    if (claimedAccount) {
                        await SavingsAccount.updateOne(
                            { _id: claimedAccount._id },
                            { $set: { isActive: true, balance: claimedAccount.balance }, $unset: { deletedAt: 1 } }
                        );
                    }
                } catch (undoError) {
                    logger.error(`[SavingsAccountController - deleteSavingsAccount][${operationId}] Could not undo partial delete: ${undoError.message}`);
                }
            }
            
            // Determine appropriate status code based on error type
            let statusCode = 500;
            if (error.message.includes('not found') || error.message.includes('already deleted')) {
                statusCode = 404;
            } else if (error.message.includes('Invalid') || error.message.includes('required')) {
                statusCode = 400;
            }
            
            return res.status(statusCode).json({ 
                error: 'Failed to delete savings account', 
                details: error.message,
                operationId: operationId
            });
        } finally {
            // Always end the session if it exists
            if (session) {
                session.endSession();
                if (isDev) logger.debug(`[SavingsAccountController - deleteSavingsAccount][${operationId}] Session ended`);
            }
        }
    }

    static async updateSavingsAccount(req, res) {
        try {
            const userId = getAuthenticatedUserId(req);
            const { id } = req.params;

            if (!ObjectId.isValid(id)) {
                return res.status(400).json({ error: 'Invalid savings account ID format' });
            }

            const updates = {};

            if (typeof req.body.name === 'string') {
                const trimmedName = req.body.name.trim();
                if (!trimmedName) {
                    return res.status(400).json({ error: 'Savings account name cannot be empty' });
                }
                updates.name = trimmedName;
            }

            if (Object.prototype.hasOwnProperty.call(req.body, 'automation')) {
                updates.automation = req.body.automation;
            }

            if (Object.keys(updates).length === 0) {
                return res.status(400).json({ error: 'No valid fields provided for update' });
            }

            const account = await SavingsAccount.findOneAndUpdate(
                { _id: id, userId, isActive: true },
                { $set: updates },
                { new: true, runValidators: true }
            );
            if (!account) {
                return res.status(404).json({ error: 'Savings account not found' });
            }
            res.json(account);
        } catch (error) {
            res.status(400).json({ error: 'Failed to update savings account', details: error.message });
        }
    }

    static async updateTransaction(req, res) {
        try {
            const userId = getAuthenticatedUserId(req);
            const transactionId = req.params.id;
            const account = await SavingsAccount.findOne({
                userId,
                isActive: true,
                'transactions._id': transactionId
            });
            if (!account) {
                return res.status(404).json({ error: 'Savings transaction not found' });
            }

            const transaction = account.transactions.id(transactionId);
            if (!transaction) {
                return res.status(404).json({ error: 'Transaction not found' });
            }

            const allowedUpdates = ['amount', 'type', 'description', 'date', 'category', 'walletId'];
            allowedUpdates.forEach((field) => {
                if (field in req.body) {
                    transaction[field] = req.body[field];
                }
            });

            await account.save();
            res.json(account);
        } catch (error) {
            res.status(400).json({ error: 'Failed to update transaction' });
        }
    }

    static async depositToSavings(req, res) {
        try {
            const { walletId, amount } = req.body;
            const accountId = req.params.accountId;
            const userId = getAuthenticatedUserId(req);
            const numericAmount = parseFloat(amount);

            if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
                return res.status(400).json({ error: 'Amount must be a positive number' });
            }

            if (!ObjectId.isValid(accountId) || !ObjectId.isValid(walletId)) {
                return res.status(400).json({ error: 'Invalid account or wallet ID format' });
            }
            
            // Use atomic operations to prevent race conditions
            const walletUpdate = await Wallet.findOneAndUpdate(
                { 
                    _id: walletId, 
                    userId, 
                    isActive: true,
                    balance: { $gte: numericAmount }  // Atomic balance check
                },
                { 
                    $inc: { balance: -numericAmount }  // Atomic decrement
                },
                { 
                    runValidators: true 
                }
            );

            if (!walletUpdate) {
                return res.status(400).json({ error: 'Insufficient funds in wallet or wallet not found' });
            }

            const accountUpdate = await SavingsAccount.findOneAndUpdate(
                { 
                    _id: accountId, 
                    userId, 
                    isActive: true 
                },
                { 
                    $inc: { balance: numericAmount }  // Atomic increment
                },
                { 
                    new: true,
                    runValidators: true
                }
            );

            if (!accountUpdate) {
                // Rollback wallet
                await Wallet.findOneAndUpdate(
                    { _id: walletId, userId },
                    { $inc: { balance: numericAmount } }
                );
                return res.status(404).json({ error: 'Savings account not found' });
            }

            res.json({ message: 'Deposit successful', account: accountUpdate });
        } catch (error) {
            res.status(500).json({ error: 'Deposit failed', details: error.message });
        }
    }

    static async withdrawFromSavings(req, res) {
        try {
            const { walletId, amount } = req.body;
            const accountId = req.params.accountId;
            const userId = getAuthenticatedUserId(req);
            const numericAmount = parseFloat(amount);

            if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
                return res.status(400).json({ error: 'Amount must be a positive number' });
            }

            if (!ObjectId.isValid(accountId) || !ObjectId.isValid(walletId)) {
                return res.status(400).json({ error: 'Invalid account or wallet ID format' });
            }
            
            // Use atomic operations to prevent race conditions
            const accountUpdate = await SavingsAccount.findOneAndUpdate(
                { 
                    _id: accountId, 
                    userId, 
                    isActive: true,
                    balance: { $gte: numericAmount }  // Atomic balance check
                },
                { 
                    $inc: { balance: -numericAmount }  // Atomic decrement
                },
                { 
                    new: true,
                    runValidators: true 
                }
            );

            if (!accountUpdate) {
                return res.status(400).json({ error: 'Insufficient funds in account or account not found' });
            }

            const walletUpdate = await Wallet.findOneAndUpdate(
                { 
                    _id: walletId, 
                    userId, 
                    isActive: true 
                },
                { 
                    $inc: { balance: numericAmount }  // Atomic increment
                },
                { 
                    new: true,
                    runValidators: true
                }
            );

            if (!walletUpdate) {
                // Rollback account
                await SavingsAccount.findOneAndUpdate(
                    { _id: accountId, userId },
                    { $inc: { balance: numericAmount } }
                );
                return res.status(404).json({ error: 'Wallet not found' });
            }

            res.json({ message: 'Withdrawal successful', account: accountUpdate });
        } catch (error) {
            res.status(500).json({ error: 'Withdrawal failed', details: error.message });
        }
    }

    static async transferBetweenAccounts(req, res) {
        try {
            const { fromAccountId, toAccountId, amount } = req.body;
            const userId = getAuthenticatedUserId(req);
            const numericAmount = parseFloat(amount);
            
            // Validate inputs
            if (!fromAccountId || !toAccountId || amount === undefined) {
                return res.status(400).json({ error: 'Missing required fields' });
            }

            if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
                return res.status(400).json({ error: 'Amount must be a positive number' });
            }

            if (!ObjectId.isValid(fromAccountId) || !ObjectId.isValid(toAccountId)) {
                return res.status(400).json({ error: 'Invalid account ID format' });
            }

            if (String(fromAccountId) === String(toAccountId)) {
                return res.status(400).json({ error: 'Source and destination accounts must be different' });
            }
            
            // Use atomic operations to prevent race conditions
            const fromAccountUpdate = await SavingsAccount.findOneAndUpdate(
                { 
                    _id: fromAccountId, 
                    userId, 
                    isActive: true,
                    balance: { $gte: numericAmount }  // Atomic balance check
                },
                { 
                    $inc: { balance: -numericAmount }  // Atomic decrement
                },
                { 
                    runValidators: true 
                }
            );

            if (!fromAccountUpdate) {
                return res.status(400).json({ error: 'Insufficient funds in source account or account not found' });
            }

            const toAccountUpdate = await SavingsAccount.findOneAndUpdate(
                { 
                    _id: toAccountId, 
                    userId, 
                    isActive: true 
                },
                { 
                    $inc: { balance: numericAmount }  // Atomic increment
                },
                { 
                    new: true,
                    runValidators: true
                }
            );

            if (!toAccountUpdate) {
                // Rollback source account
                await SavingsAccount.findOneAndUpdate(
                    { _id: fromAccountId, userId },
                    { $inc: { balance: numericAmount } }
                );
                return res.status(404).json({ error: 'Destination account not found' });
            }
            
            // Refresh documents for response
            const fromAccount = await SavingsAccount.findById(fromAccountId);
            const toAccount = toAccountUpdate;
            
            res.json({ 
                message: 'Transfer successful', 
                fromAccount, 
                toAccount 
            });
        } catch (error) {
            res.status(500).json({ 
                error: 'Transfer failed', 
                details: error.message 
            });
        }
    }
}

module.exports = SavingsAccountController;

