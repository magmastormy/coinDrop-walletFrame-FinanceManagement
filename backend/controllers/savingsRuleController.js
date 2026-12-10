const { toIdString } = require('../utils/idUtils');
const logger = require('../utils/logger');

const mongoose = require('mongoose');
const SavingsRule = require('../models/SavingsRule');
const SavingsAccount = require('../models/SavingsAccount');
const Wallet = require('../models/Wallet');
const SavingsGoal = require('../models/SavingsGoal');
const { executeRulesForTransaction, executeScheduledRules } = require('../services/savingsRuleExecutor');
const { getAuthenticatedUserId } = require('../utils/authUser');

// Only these fields can be written by a client, userId and lastExecuted are never taken from the body
const RULE_FIELDS = [
    'goalId', 'name', 'description', 'active', 'triggerType', 'savePercentage', 'saveBudgetUnderflow',
    'roundUpTransactions', 'savingsPriority', 'scheduleFrequency', 'scheduleDay', 'scheduleAmount', 'sourceWalletId'
];

const pickRuleFields = (body) => Object.fromEntries(
    Object.entries(body || {}).filter(([key]) => RULE_FIELDS.includes(key))
);

// A rule may only move money out of the user's own wallet and into the user's own goal or savings account
const validateRuleOwnership = async (userId, fields) => {
    if (fields.goalId !== undefined) {
        const [goal, account] = await Promise.all([
            mongoose.isValidObjectId(fields.goalId) ? SavingsGoal.exists({ _id: fields.goalId, userId, isActive: true }) : null,
            mongoose.isValidObjectId(fields.goalId) ? SavingsAccount.exists({ _id: fields.goalId, userId, isActive: true }) : null
        ]);
        if (!goal && !account) {
            return 'goalId must be one of your savings goals or savings accounts';
        }
    }

    if (fields.sourceWalletId) {
        const wallet = mongoose.isValidObjectId(fields.sourceWalletId)
            ? await Wallet.exists({ _id: fields.sourceWalletId, userId, isActive: true })
            : null;
        if (!wallet) {
            return 'sourceWalletId must be one of your wallets';
        }
    }

    return null;
};

class SavingsRuleController {
    // Get all rules for a user
    static async getUserRules(req, res) {
        try {
            const userId = getAuthenticatedUserId(req);
            const rules = await SavingsRule.find({ userId });
            res.json(rules);
        } catch (error) {
            logger.error('Error fetching savings rules:', error);
            res.status(500).json({ error: 'Failed to fetch savings rules' });
        }
    }

    // Create a new rule
    static async createRule(req, res) {
        try {
            const userId = getAuthenticatedUserId(req);
            
            if (!userId) {
                return res.status(400).json({ error: 'User ID is required' });
            }
            
            const fields = pickRuleFields(req.body);
            const ownershipError = await validateRuleOwnership(userId, fields);
            if (ownershipError) {
                return res.status(400).json({ error: ownershipError });
            }

            const newRule = new SavingsRule({
                ...fields,
                userId
            });

            await newRule.save();
            res.status(201).json(newRule);
        } catch (error) {
            logger.error('Error creating savings rule:', error);
            res.status(400).json({ error: 'Failed to create savings rule' });
        }
    }

    // Update a rule
    static async updateRule(req, res) {
        try {
            const { ruleId } = req.params;
            const userId = getAuthenticatedUserId(req);
            
            if (!userId) {
                return res.status(400).json({ error: 'User ID is required' });
            }
            
            const fields = pickRuleFields(req.body);
            const ownershipError = await validateRuleOwnership(userId, fields);
            if (ownershipError) {
                return res.status(400).json({ error: ownershipError });
            }

            const updatedRule = await SavingsRule.findOneAndUpdate(
                { _id: ruleId, userId },
                { $set: fields },
                { new: true, runValidators: true }
            );
            
            if (!updatedRule) {
                return res.status(404).json({ error: 'Savings rule not found' });
            }
            
            res.json(updatedRule);
        } catch (error) {
            logger.error('Error updating savings rule:', error);
            res.status(400).json({ error: 'Failed to update savings rule' });
        }
    }

    // Delete a rule
    static async deleteRule(req, res) {
        try {
            const { ruleId } = req.params;
            const userId = getAuthenticatedUserId(req);
            
            if (!userId) {
                return res.status(400).json({ error: 'User ID is required' });
            }
            
            const deletedRule = await SavingsRule.findOneAndDelete({ _id: ruleId, userId });
            
            if (!deletedRule) {
                return res.status(404).json({ error: 'Savings rule not found' });
            }
            
            res.json({ message: 'Savings rule deleted successfully' });
        } catch (error) {
            logger.error('Error deleting savings rule:', error);
            res.status(400).json({ error: 'Failed to delete savings rule' });
        }
    }

    // Execute rules for a transaction
    static async executeRules(req, res) {
        try {
            const userId = getAuthenticatedUserId(req);
            const { transactionData } = req.body;
            if (!userId || !transactionData) {
                return res.status(400).json({ error: 'User ID and transactionData are required' });
            }
            const result = await executeRulesForTransaction(userId, transactionData);
            return res.json(result);
        } catch (error) {
            logger.error('Error executing savings rules:', error);
            return res.status(500).json({ error: 'Failed to execute savings rules' });
        }
    }

    // Execute all rules for a user
    static async executeAllRules(req, res) {
        try {
            const userId = getAuthenticatedUserId(req);
            if (!userId) {
                return res.status(400).json({ error: 'User ID is required' });
            }
            
            // Scheduled rules run when they are due, wallets are only debited with enough funds
            const result = await executeScheduledRules(userId);

            res.json({
                executedRules: result.executed,
                details: result.details
            });
        } catch (error) {
            logger.error('Error executing all savings rules:', error);
            res.status(500).json({ error: 'Failed to execute savings rules' });
        }
    }

    // Get rule statistics
    static async getRuleStats(req, res) {
        try {
            const userId = getAuthenticatedUserId(req);
            
            // Get all rules for the user
            const rules = await SavingsRule.find({ userId });
            
            // Calculate basic statistics
            const stats = {
                totalRules: rules.length,
                activeRules: rules.filter(rule => rule.active).length,
                rulesByType: {}
            };
            
            // Count rules by type
            rules.forEach(rule => {
                if (!stats.rulesByType[rule.triggerType]) {
                    stats.rulesByType[rule.triggerType] = 0;
                }
                stats.rulesByType[rule.triggerType]++;
            });
            
            res.json(stats);
        } catch (error) {
            logger.error('Error fetching rule statistics:', error);
            res.status(500).json({ error: 'Failed to fetch rule statistics' });
        }
    }

    // Setup auto-transfer
    static async setupAutoTransfer(req, res) {
        try {
            const userId = getAuthenticatedUserId(req);
            const { amount, frequency, startDate } = req.body;
            const sourceWalletId = toIdString(req.body.sourceWalletId);
            const targetAccountId = toIdString(req.body.targetAccountId);
            
            if (!userId || !req.body.sourceWalletId || !req.body.targetAccountId || !amount) {
                return res.status(400).json({ error: 'Missing required fields' });
            }

            const numericAmount = Number(amount);
            if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
                return res.status(400).json({ error: 'Amount must be a positive number' });
            }
            if (frequency !== undefined && !['daily', 'weekly', 'monthly', 'none'].includes(frequency)) {
                return res.status(400).json({ error: 'Frequency must be daily, weekly, monthly or none' });
            }
            if (!sourceWalletId || !targetAccountId) {
                return res.status(400).json({ error: 'Invalid wallet or savings account id' });
            }

            // Validate source wallet
            const wallet = await Wallet.findOne({ _id: sourceWalletId, userId, isActive: true });
            if (!wallet) {
                return res.status(404).json({ error: 'Source wallet not found' });
            }

            // Validate target savings account
            const savingsAccount = await SavingsAccount.findOne({ _id: targetAccountId, userId, isActive: true });
            if (!savingsAccount) {
                return res.status(404).json({ error: 'Target savings account not found' });
            }
            
            // Create auto-transfer rule
            const autoTransferRule = new SavingsRule({
                userId,
                goalId: savingsAccount._id, // Use savings account as goal
                name: 'Auto-Transfer Rule',
                triggerType: 'scheduled',
                active: true,
                scheduleFrequency: frequency,
                scheduleAmount: numericAmount,
                sourceWalletId,
                lastExecuted: null
            });
            
            await autoTransferRule.save();
            res.status(201).json(autoTransferRule);
        } catch (error) {
            logger.error('Error setting up auto-transfer:', error);
            res.status(500).json({ error: 'Failed to setup auto-transfer' });
        }
    }

    // Update goal-based savings
    static async updateGoalBasedSavings(req, res) {
        try {
            const userId = getAuthenticatedUserId(req);
            const { goalId } = req.params;
            const { autoSaveEnabled, targetAmount, deadline } = req.body;
            
            if (!userId || !goalId) {
                return res.status(400).json({ error: 'Missing required fields' });
            }

            const ownsGoal = mongoose.isValidObjectId(goalId)
                ? await SavingsGoal.exists({ _id: goalId, userId, isActive: true })
                : null;
            if (!ownsGoal) {
                return res.status(404).json({ error: 'Savings goal not found' });
            }

            // Find or create goal-based savings rule
            let rule = await SavingsRule.findOne({ userId, goalId });
            
            if (!rule) {
                rule = new SavingsRule({
                    userId,
                    goalId,
                    name: 'Goal-Based Savings Rule',
                    triggerType: 'income',
                    active: Boolean(autoSaveEnabled),
                    savePercentage: 10, // Default 10%
                    savingsPriority: 'high'
                });
            } else {
                rule.active = Boolean(autoSaveEnabled);
                if (autoSaveEnabled) {
                    rule.savingsPriority = 'high';
                }
            }
            
            await rule.save();
            res.json(rule);
        } catch (error) {
            logger.error('Error updating goal-based savings:', error);
            res.status(500).json({ error: 'Failed to update goal-based savings' });
        }
    }
}

module.exports = SavingsRuleController;
