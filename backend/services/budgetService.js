const Budget = require('../models/Budget');
const Transaction = require('../models/Transaction');
const Category = require('../models/Category');
const mongoose = require('mongoose');
const logger = require('../utils/logger');

// A budget's end date is a whole day: anything dated on that day still belongs to it
const startOfNextDay = (date) => {
    const next = new Date(date);
    next.setUTCHours(0, 0, 0, 0);
    next.setUTCDate(next.getUTCDate() + 1);
    return next;
};

class BudgetService {
    /**
     * Work out the period that follows a finished one (calendar aware, like the renew endpoint)
     */
    static getNextPeriod(endDate, period) {
        const startDate = new Date(endDate);
        startDate.setDate(startDate.getDate() + 1);
        const nextEndDate = new Date(startDate);

        switch (period) {
            case 'weekly':
                nextEndDate.setDate(nextEndDate.getDate() + 6);
                break;
            case 'monthly':
                nextEndDate.setMonth(nextEndDate.getMonth() + 1, 0); // Last day of month
                break;
            case 'yearly':
                nextEndDate.setMonth(11, 31); // Last day of year
                break;
            default: // daily: starts and ends on the same day
                break;
        }

        return { startDate, endDate: nextEndDate };
    }

    /**
     * Update budget spent amount by aggregating transactions
     */
    static async updateBudgetSpent(budgetId) {
        const budget = await Budget.findById(budgetId);
        if (!budget) return null;

        const categoryQuery = [budget.category];
        
        // Include subcategories if configured
        if (budget.includeSubcategories) {
            const category = await Category.findById(budget.category);
            if (category) {
                const subcategories = await category.getAllDescendants();
                categoryQuery.push(...subcategories.map(sub => sub._id));
            }
        }

        const totalSpent = await Transaction.aggregate([
            {
                $match: {
                    budgetId: budget._id,
                    categoryId: { $in: categoryQuery },
                    affectsBudget: true,
                    date: budget.endDate
                        ? { $gte: budget.startDate, $lt: startOfNextDay(budget.endDate) }
                        : { $gte: budget.startDate }
                }
            },
            {
                $group: {
                    _id: null,
                    total: { $sum: '$amount' }
                }
            }
        ]);

        // Written atomically so a concurrent edit of the budget isn't overwritten
        return Budget.findByIdAndUpdate(
            budget._id,
            { $set: { spent: totalSpent[0]?.total || 0 } },
            { new: true }
        );
    }

    /**
     * Calculate remaining budget amount
     */
    static calculateRemainingAmount(budget) {
        const total = budget.amount + (budget.rollover?.enabled ? budget.rollover.amount : 0);
        return Math.max(0, total - (budget.spent || 0) - (budget.committed || 0));
    }

    /**
     * Get all user budgets with calculated spent amounts
     */
    static async getUserBudgetsWithSpent(userId) {
        const budgets = await Budget.find({ userId })
            .populate('category')
            .sort({ startDate: -1 });

        // Calculate remaining for each budget
        const budgetsWithRemaining = budgets.map(budget => ({
            ...budget.toObject(),
            remaining: this.calculateRemainingAmount(budget)
        }));

        return budgetsWithRemaining;
    }

    /**
     * Update budget spent after transaction change
     */
    static async recalculateBudgetForTransaction(transactionId) {
        const transaction = await Transaction.findById(transactionId)
            .populate('budgetId');
        
        if (!transaction || !transaction.budgetId) return;

        await this.updateBudgetSpent(transaction.budgetId._id);
    }

    /**
     * Validate transaction against budget constraints
     */
    static async validateTransactionAgainstBudget(budgetId, transactionData) {
        const budget = await Budget.findById(budgetId);
        
        if (!budget) {
            return {
                valid: false,
                error: 'BUDGET_NOT_FOUND',
                message: 'Budget not found'
            };
        }

        if (!budget.isActive) {
            return {
                valid: false,
                error: 'BUDGET_INACTIVE',
                message: 'Budget is not active'
            };
        }

        // Check date range
        const txDate = transactionData.date ? new Date(transactionData.date) : new Date();
        if (txDate < budget.startDate || (budget.endDate && txDate >= startOfNextDay(budget.endDate))) {
            return {
                valid: false,
                error: 'OUTSIDE_BUDGET_PERIOD',
                message: 'Transaction date outside budget period'
            };
        }

        // Check type match
        if (budget.type !== transactionData.type) {
            return {
                valid: false,
                error: 'TYPE_MISMATCH',
                message: 'Transaction type does not match budget type'
            };
        }

        // Check remaining budget
        const remaining = this.calculateRemainingAmount(budget);
        if (transactionData.type === 'expense' && transactionData.amount > remaining) {
            return {
                valid: false,
                error: 'EXCEEDS_BUDGET',
                message: `Transaction exceeds remaining budget`,
                details: {
                    remaining,
                    requested: transactionData.amount,
                    difference: transactionData.amount - remaining
                }
            };
        }

        return { valid: true };
    }

    /**
     * Get budget utilization statistics
     */
    static async getBudgetUtilization(userId) {
        const budgets = await Budget.find({ userId, isActive: true });
        
        const utilization = await Promise.all(budgets.map(async budget => {
            const remaining = this.calculateRemainingAmount(budget);
            const used = budget.spent;
            const total = budget.amount + (budget.rollover?.enabled ? budget.rollover.amount : 0);
            
            return {
                budgetId: budget._id,
                name: budget.name,
                category: budget.category,
                total,
                used,
                remaining,
                utilizationPercent: total > 0 ? (used / total) * 100 : 0,
                status: this.getBudgetStatus(budget)
            };
        }));

        return utilization;
    }

    /**
     * Get budget status based on utilization
     */
    static getBudgetStatus(budget) {
        const total = budget.amount + (budget.rollover?.enabled ? budget.rollover.amount : 0);
        const utilization = total > 0 ? (budget.spent / total) * 100 : 0;

        if (utilization >= 100) return 'exceeded';
        if (utilization >= 90) return 'critical';
        if (utilization >= 75) return 'warning';
        if (utilization >= 50) return 'moderate';
        return 'healthy';
    }

    /**
     * Auto-renew recurring budgets
     */
    static async autoRenewRecurringBudgets() {
        const recurringBudgets = await Budget.find({
            'automation.recurring.enabled': true,
            'automation.recurring.autoRenew': true,
            endDate: { $lte: new Date() },
            isActive: true
        });

        const renewed = [];
        
        for (const budget of recurringBudgets) {
            try {
                const nextPeriod = BudgetService.getNextPeriod(budget.endDate, budget.period);

                // Create new budget instance
                const newBudget = new Budget({
                    userId: budget.userId,
                    name: budget.name,
                    amount: budget.amount,
                    type: budget.type,
                    period: budget.period,
                    startDate: nextPeriod.startDate,
                    endDate: nextPeriod.endDate,
                    walletId: budget.walletId,
                    category: budget.category,
                    includeSubcategories: budget.includeSubcategories,
                    automation: budget.automation,
                    rollover: budget.rollover,
                    spent: 0,
                    committed: 0,
                    isActive: true
                });

                await newBudget.save();
                renewed.push(newBudget._id);

                // Retire the old budget so it is not renewed again
                await Budget.updateOne({ _id: budget._id }, { $set: { isActive: false } });

            } catch (error) {
                logger.error(`Failed to renew budget ${budget._id}`, {
                    budgetId: budget._id,
                    error: error.message,
                    stack: error.stack
                });
            }
        }

        return renewed;
    }
}

module.exports = BudgetService;
