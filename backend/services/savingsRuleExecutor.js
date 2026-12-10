const { toIdString } = require('../utils/idUtils');
const SavingsRule = require('../models/SavingsRule');
const Transaction = require('../models/Transaction');
const Wallet = require('../models/Wallet');
const SavingsAccount = require('../models/SavingsAccount');
const SavingsGoal = require('../models/SavingsGoal');
const logger = require('../utils/logger');

const round2 = (value) => Math.round(value * 100) / 100;

/**
 * Credits what a rule points at. Goal based rules store a savings goal id in goalId,
 * auto-transfer rules store a savings account id there. Anything else falls back to
 * the user's oldest active savings account.
 * @returns {Object|null} - { type, id } of the credited target
 */
async function creditTarget(userId, goalId, amount) {
    const goal = await SavingsGoal.findOneAndUpdate(
        { _id: goalId, userId, isActive: true },
        { $inc: { currentAmount: amount } },
        { new: true }
    );
    if (goal) {
        return { type: 'goal', id: goal._id };
    }

    const account = await SavingsAccount.findOneAndUpdate(
        { _id: goalId, userId, isActive: true },
        { $inc: { balance: amount } },
        { new: true }
    );
    if (account) {
        return { type: 'account', id: account._id };
    }

    const fallback = await SavingsAccount.findOneAndUpdate(
        { userId, isActive: true },
        { $inc: { balance: amount } },
        { new: true, sort: { createdAt: 1 } }
    );
    return fallback ? { type: 'account', id: fallback._id } : null;
}

/**
 * Moves money from one of the user's wallets into the rule's target.
 * The wallet is debited atomically so it can never go negative, and is
 * refunded if there is nothing to credit.
 * @returns {Number|null} - amount saved, or null when nothing was moved
 */
async function transferToSavings(userId, rule, rawWalletId, amount, description) {
    const saveAmount = round2(amount);
    const walletId = toIdString(rawWalletId);
    if (!(saveAmount > 0) || !walletId) {
        return null;
    }

    const wallet = await Wallet.findOneAndUpdate(
        { _id: walletId, userId, isActive: true, balance: { $gte: saveAmount } },
        { $inc: { balance: -saveAmount } },
        { new: true }
    );
    if (!wallet) {
        return null;
    }

    const target = await creditTarget(userId, rule.goalId, saveAmount);
    if (!target) {
        await Wallet.updateOne({ _id: wallet._id }, { $inc: { balance: saveAmount } });
        return null;
    }

    try {
        await Transaction.create({
            userId,
            type: 'transfer',
            amount: saveAmount,
            walletId: wallet._id,
            savingsGoalId: target.type === 'goal' ? target.id : undefined,
            description
        });
    } catch (error) {
        // The money has moved, only the bookkeeping entry is missing
        logger.error('Failed to record savings rule transfer:', { ruleId: rule._id, error: error.message });
    }

    return saveAmount;
}

/**
 * Executes applicable savings rules when a transaction occurs.
 * @param {ObjectId} userId - ID of the user
 * @param {Object} transactionData - Created transaction data with { amount, type, walletId, ... }
 * @returns {Object} - { executed: Number, details: Array }
 */
async function executeRulesForTransaction(userId, transactionData) {
    const rules = await SavingsRule.find({ userId, active: true });
    const results = [];
    const amt = parseFloat(transactionData.amount);

    if (!Number.isFinite(amt) || amt <= 0) {
        return { executed: 0, details: results };
    }

    for (const rule of rules) {
        let saveAmount = 0;
        switch (rule.triggerType) {
            case 'income':
                if (transactionData.type === 'income') {
                    saveAmount = amt * (rule.savePercentage / 100);
                }
                break;
            case 'expense':
                if (transactionData.type === 'expense') {
                    saveAmount = amt * (rule.savePercentage / 100);
                }
                break;
            case 'roundUp':
                if (transactionData.type === 'expense' && rule.roundUpTransactions) {
                    saveAmount = Math.ceil(amt) - amt;
                }
                break;
            case 'budgetUnderflow':
                // Placeholder: implement budget underflow logic
                break;
            case 'scheduled':
                // Scheduled rules are handled separately
                break;
            default:
                break;
        }

        if (saveAmount > 0) {
            // Without a source wallet the money comes from the wallet the transaction used,
            // savings are never credited without a matching debit
            const saved = await transferToSavings(
                userId,
                rule,
                rule.sourceWalletId || transactionData.walletId,
                saveAmount,
                `Savings rule: ${rule.name}`
            );

            if (saved) {
                await SavingsRule.updateOne({ _id: rule._id }, { $set: { lastExecuted: new Date() } });
                results.push({ ruleId: rule._id, saved });
            }
        }
    }

    return { executed: results.length, details: results };
}

const isScheduledRuleDue = (rule, now) => {
    if (!rule.lastExecuted) {
        return true;
    }

    const last = new Date(rule.lastExecuted);
    switch (rule.scheduleFrequency) {
        case 'daily':
            return now - last >= 24 * 60 * 60 * 1000;
        case 'weekly':
            return now - last >= 7 * 24 * 60 * 60 * 1000;
        case 'monthly': {
            const next = new Date(last);
            next.setMonth(next.getMonth() + 1);
            return now >= next;
        }
        default:
            // 'none' is a one-off transfer, it has already run
            return false;
    }
};

/**
 * Executes the user's scheduled rules that are due.
 * A rule is claimed by moving lastExecuted first, so parallel calls cannot run it twice.
 * @param {ObjectId} userId - ID of the user
 * @returns {Object} - { executed: Number, details: Array }
 */
async function executeScheduledRules(userId) {
    const rules = await SavingsRule.find({ userId, active: true, triggerType: 'scheduled' });
    const now = new Date();
    const results = [];

    for (const rule of rules) {
        if (!(rule.scheduleAmount > 0) || !rule.sourceWalletId || !isScheduledRuleDue(rule, now)) {
            continue;
        }

        const claimed = await SavingsRule.findOneAndUpdate(
            { _id: rule._id, lastExecuted: rule.lastExecuted ?? null },
            { $set: { lastExecuted: now } }
        );
        if (!claimed) {
            continue;
        }

        const saved = await transferToSavings(
            userId,
            rule,
            rule.sourceWalletId,
            rule.scheduleAmount,
            `Scheduled transfer from rule: ${rule.name}`
        );

        if (saved) {
            results.push({ ruleId: rule._id, name: rule.name, amount: saved });
        } else {
            // Nothing moved (for example not enough funds), so it stays due
            await SavingsRule.updateOne({ _id: rule._id }, { $set: { lastExecuted: rule.lastExecuted ?? null } });
        }
    }

    return { executed: results.length, details: results };
}

module.exports = { executeRulesForTransaction, executeScheduledRules };
