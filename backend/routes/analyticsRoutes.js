const express = require('express');
const { authMiddleware } = require('../middleware/authMiddleware');
const Transaction = require('../models/Transaction');
const { getAuthenticatedUserId } = require('../utils/authUser');
const UserProfile = require('../models/UserProfile');
const AnalyticsController = require('../controllers/analyticsController');
const { query } = require('express-validator');
const { validationMiddleware } = require('../middleware/validationMiddleware');

const router = express.Router();

// Validation middleware
const timeRangeValidation = [
    query('timeRange')
        .optional()
        .isIn(['week', 'month', 'quarter', 'year'])
        .withMessage('Invalid time range')
];

// Protect all routes
router.use(authMiddleware);

// Analytics routes
router.get('/overview', AnalyticsController.getFinancialOverview);
router.get('/spending-trends', timeRangeValidation, validationMiddleware, AnalyticsController.getSpendingTrends);
router.get('/category-breakdown', timeRangeValidation, validationMiddleware, AnalyticsController.getCategoryBreakdown);
router.get('/savings-progress', AnalyticsController.getSavingsProgress);

// Legacy routes
router.get('/merchant-analytics', async (req, res) => {
    try {
        const analytics = await Transaction.aggregate([
            { $match: { userId: req.user._id } },
            { $group: {
                _id: '$description',
                totalSpent: { $sum: '$amount' },
                count: { $sum: 1 }
            }},
            { $sort: { totalSpent: -1 } },
            { $limit: 20 }
        ]);
        res.json({ analytics });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

router.get('/budget-insights', async (req, res) => {
    try {
        const transactions = await Transaction.aggregate([
            { $match: { userId: req.user._id } },
            { $group: {
                _id: '$budgetId',
                totalSpent: { $sum: '$amount' },
                transactionCount: { $sum: 1 }
            }},
            { $lookup: {
                from: 'budgets',
                localField: '_id',
                foreignField: '_id',
                as: 'budget'
            }},
            { $unwind: '$budget' }
        ]);

        res.json({ insights: transactions });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

router.get('/savings-recommendations', async (req, res) => {
    try {
        const transactions = await Transaction.aggregate([
            { $match: { 
                userId: req.user._id,
                type: 'expense'
            }},
            { $group: {
                _id: '$categoryId',
                totalSpent: { $sum: '$amount' },
                averageAmount: { $avg: '$amount' },
                frequency: { $sum: 1 }
            }},
            { $sort: { totalSpent: -1 } }
        ]);

        const recommendations = transactions.map(t => ({
            category: t._id,
            totalSpent: t.totalSpent,
            averageAmount: t.averageAmount,
            frequency: t.frequency,
            recommendations: [
                t.averageAmount > 100 ? 'Consider reducing frequency of these expenses' : null,
                t.frequency > 10 ? 'Look for bulk purchase options to save money' : null,
                'Compare prices across different vendors'
            ].filter(Boolean)
        }));

        res.json({ recommendations });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

router.get('/financial-health', async (req, res) => {
    try {
        const [transactions, profile] = await Promise.all([
            // The monthly averages below are over the last 12 months
            Transaction.find({ userId: req.user._id, date: { $gte: new Date(new Date().getFullYear() - 1, new Date().getMonth(), new Date().getDate()) } }),
            UserProfile.findOne({ user: req.user._id })
        ]);

        const income = transactions
            .filter(t => t.type === 'income')
            .reduce((sum, t) => sum + t.amount, 0);

        const expenses = transactions
            .filter(t => t.type === 'expense')
            .reduce((sum, t) => sum + t.amount, 0);

        const savingsRate = income > 0 ? ((income - expenses) / income) * 100 : 0;
        const expenseCategories = new Set(
            transactions.filter(t => t.type === 'expense' && t.categoryId).map(t => String(t.categoryId))
        ).size;
        const recurringExpenses = transactions.filter(t => t.isRecurring).length;

        const healthScore = Math.min(100, Math.max(0,
            savingsRate * 0.4 +
            (expenseCategories > 5 ? 20 : expenseCategories * 4) +
            (recurringExpenses < 5 ? 20 : 100 / recurringExpenses) +
            20
        ));

        res.json({
            healthScore,
            metrics: {
                savingsRate,
                expenseDiversity: expenseCategories,
                recurringExpenses,
                monthlyIncome: income / 12,
                monthlyExpenses: expenses / 12
            },
            recommendations: [
                savingsRate < 20 ? 'Try to increase your savings rate to at least 20%' : null,
                expenseCategories < 5 ? 'Consider diversifying your expenses' : null,
                recurringExpenses > 10 ? 'Review your recurring expenses for potential savings' : null
            ].filter(Boolean)
        });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// Smallest cohort we compare against, so one person's numbers can't be inferred from the result
const MIN_COMMUNITY_SIZE = 5;
const COMMUNITY_WINDOW_DAYS = 90;

const percentileOf = (value, sortedValues) => {
    if (!sortedValues.length) return null;
    const below = sortedValues.filter((other) => other < value).length;
    const equal = sortedValues.filter((other) => other === value).length;
    return Math.round(((below + equal / 2) / sortedValues.length) * 100);
};

router.get('/community-comparison', async (req, res) => {
    try {
        const userId = getAuthenticatedUserId(req);
        const since = new Date(Date.now() - COMMUNITY_WINDOW_DAYS * 24 * 60 * 60 * 1000);

        const perUser = await Transaction.aggregate([
            { $match: { date: { $gte: since }, type: { $in: ['income', 'expense'] } } },
            { $group: {
                _id: '$userId',
                income: { $sum: { $cond: [{ $eq: ['$type', 'income'] }, '$amount', 0] } },
                expenses: { $sum: { $cond: [{ $eq: ['$type', 'expense'] }, '$amount', 0] } }
            }},
            { $match: { income: { $gt: 0 } } },
            { $project: {
                savingsRate: { $multiply: [{ $divide: [{ $subtract: ['$income', '$expenses'] }, '$income'] }, 100] },
                spendingRatio: { $multiply: [{ $divide: ['$expenses', '$income'] }, 100] }
            }}
        ]);

        const mine = perUser.find((entry) => String(entry._id) === String(userId));
        if (!mine) {
            return res.json({
                available: false,
                reason: `Add income and expense transactions from the last ${COMMUNITY_WINDOW_DAYS} days to see how you compare.`
            });
        }
        if (perUser.length < MIN_COMMUNITY_SIZE) {
            return res.json({
                available: false,
                reason: 'Not enough community data yet to make a meaningful comparison.'
            });
        }

        const savingsRates = perUser.map((entry) => entry.savingsRate).sort((a, b) => a - b);
        const spendingRatios = perUser.map((entry) => entry.spendingRatio).sort((a, b) => a - b);
        const average = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
        const savingsPercentile = percentileOf(mine.savingsRate, savingsRates);
        const spendingPercentile = percentileOf(mine.spendingRatio, spendingRatios);

        const recommendations = [];
        if (savingsPercentile >= 60) recommendations.push('You are saving a larger share of your income than most people.');
        else if (savingsPercentile <= 40) recommendations.push('Most people save a larger share of their income than you. Even a small automatic transfer to savings helps.');
        if (spendingPercentile >= 60) recommendations.push('You spend a larger share of your income than most people. Review your biggest categories for cuts.');

        res.json({
            available: true,
            windowDays: COMMUNITY_WINDOW_DAYS,
            communitySize: perUser.length,
            you: {
                savingsRate: Math.round(mine.savingsRate * 10) / 10,
                spendingRatio: Math.round(mine.spendingRatio * 10) / 10
            },
            community: {
                averageSavingsRate: Math.round(average(savingsRates) * 10) / 10,
                averageSpendingRatio: Math.round(average(spendingRatios) * 10) / 10
            },
            percentileRank: {
                savings: savingsPercentile,
                spending: spendingPercentile
            },
            recommendations
        });
    } catch (error) {
        res.status(500).json({ error: 'Failed to compare with the community' });
    }
});

module.exports = router;
