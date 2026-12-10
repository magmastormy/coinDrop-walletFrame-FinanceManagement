const Transaction = require('../models/Transaction');
const Wallet = require('../models/Wallet');
const mongoose = require('mongoose');
const { getAuthenticatedUserId } = require('../utils/authUser');

// Subtracting months with setMonth overflows (Mar 31 minus one month is Mar 3), so the day is clamped
const monthsAgo = (months) => {
    const date = new Date();
    const day = date.getDate();
    date.setDate(1);
    date.setMonth(date.getMonth() - months);
    const daysInMonth = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
    date.setDate(Math.min(day, daysInMonth));
    return date;
};

const getRangeStart = (timeRange) => {
    switch (timeRange) {
        case 'week': {
            const date = new Date();
            date.setDate(date.getDate() - 7);
            return date;
        }
        case 'quarter':
            return monthsAgo(3);
        case 'year':
            return monthsAgo(12);
        default:
            return monthsAgo(1);
    }
};

class AnalyticsController {
    // Get financial overview
    static async getFinancialOverview(req, res) {
        try {
            const userId = getAuthenticatedUserId(req);

            // Whole calendar months, starting at midnight
            const now = new Date();
            const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
            const startOfLastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);

            // Optimized: Single query with aggregation
            const [walletData, expenseData] = await Promise.all([
                Wallet.aggregate([
                    {
                        $match: { userId: new mongoose.Types.ObjectId(userId), isActive: true }
                    },
                    {
                        $group: {
                            _id: null,
                            totalBalance: { $sum: '$balance' }
                        }
                    }
                ]),
                Transaction.aggregate([
                    {
                        $match: {
                            userId: new mongoose.Types.ObjectId(userId),
                            type: 'expense'
                        }
                    },
                    {
                        $facet: {
                            currentMonth: [
                                {
                                    $match: {
                                        date: { $gte: startOfMonth }
                                    }
                                },
                                {
                                    $group: {
                                        _id: null,
                                        total: { $sum: '$amount' }
                                    }
                                }
                            ],
                            lastMonth: [
                                {
                                    $match: {
                                        date: {
                                            $gte: startOfLastMonth,
                                            $lt: startOfMonth
                                        }
                                    }
                                },
                                {
                                    $group: {
                                        _id: null,
                                        total: { $sum: '$amount' }
                                    }
                                }
                            ]
                        }
                    }
                ])
            ]);

            const totalBalance = walletData[0]?.totalBalance || 0;
            const totalExpenses = expenseData[0]?.currentMonth[0]?.total || 0;
            const lastMonthTotal = expenseData[0]?.lastMonth[0]?.total || 0;
            const expenseChange = lastMonthTotal ? 
                ((totalExpenses - lastMonthTotal) / lastMonthTotal) * 100 : 0;

            // Get income for same period
            const [incomeData] = await Transaction.aggregate([
                {
                    $match: {
                        userId: new mongoose.Types.ObjectId(userId),
                        type: 'income',
                        date: { $gte: startOfMonth }
                    }
                },
                {
                    $group: {
                        _id: null,
                        total: { $sum: '$amount' }
                    }
                }
            ]);

            const totalSavings = (incomeData?.total || 0) - totalExpenses;

            res.json({
                totalBalance,
                totalExpenses,
                totalSavings,
                expenseChange
            });
        } catch (error) {
            res.status(500).json({
                error_code: 'ANALYTICS_FETCH_FAILED',
                message: 'Failed to retrieve financial overview',
                details: error.message
            });
        }
    }

    // Get spending trends
    static async getSpendingTrends(req, res) {
        try {
            const userId = getAuthenticatedUserId(req);
            const { timeRange = 'month' } = req.query;

            const startDate = getRangeStart(timeRange);

            const trends = await Transaction.aggregate([
                {
                    $match: {
                        userId: new mongoose.Types.ObjectId(userId),
                        type: 'expense',
                        date: { $gte: startDate }
                    }
                },
                {
                    $group: {
                        _id: {
                            $dateToString: { 
                                format: ['quarter', 'year'].includes(timeRange) ? '%Y-%m' : '%Y-%m-%d',
                                date: '$date'
                            }
                        },
                        amount: { $sum: '$amount' }
                    }
                },
                {
                    $sort: { '_id': 1 }
                }
            ]);

            res.json(trends);
        } catch (error) {
            res.status(500).json({
                error: 'Failed to retrieve spending trends',
                details: error.message
            });
        }
    }

    // Get category breakdown
    static async getCategoryBreakdown(req, res) {
        try {
            const userId = getAuthenticatedUserId(req);
            const { timeRange = 'month' } = req.query;

            const startDate = getRangeStart(timeRange);

            const breakdown = await Transaction.aggregate([
                {
                    $match: {
                        userId: new mongoose.Types.ObjectId(userId),
                        type: 'expense',
                        date: { $gte: startDate }
                    }
                },
                {
                    $group: {
                        _id: '$categoryId',
                        value: { $sum: '$amount' }
                    }
                },
                {
                    $lookup: {
                        from: 'categories',
                        localField: '_id',
                        foreignField: '_id',
                        as: 'categoryInfo'
                    }
                },
                {
                    $project: {
                        name: { $ifNull: [{ $arrayElemAt: ['$categoryInfo.name', 0] }, 'Uncategorized'] },
                        value: 1,
                        _id: 0
                    }
                },
                {
                    $sort: { value: -1 }
                }
            ]);

            res.json(breakdown);
        } catch (error) {
            res.status(500).json({
                error: 'Failed to retrieve category breakdown',
                details: error.message
            });
        }
    }

    // Get savings progress
    static async getSavingsProgress(req, res) {
        try {
            const userId = getAuthenticatedUserId(req);
            const months = 6; // Last 6 months

            const now = new Date();
            const startDate = new Date(now.getFullYear(), now.getMonth() - months, 1);

            const progress = await Transaction.aggregate([
                {
                    $match: {
                        userId: new mongoose.Types.ObjectId(userId),
                        date: { $gte: startDate }
                    }
                },
                {
                    $group: {
                        _id: {
                            month: { $month: '$date' },
                            year: { $year: '$date' }
                        },
                        income: {
                            $sum: {
                                $cond: [{ $eq: ['$type', 'income'] }, '$amount', 0]
                            }
                        },
                        expenses: {
                            $sum: {
                                $cond: [{ $eq: ['$type', 'expense'] }, '$amount', 0]
                            }
                        }
                    }
                },
                {
                    $sort: {
                        '_id.year': 1,
                        '_id.month': 1
                    }
                },
                {
                    $project: {
                        _id: 0,
                        month: {
                            $dateToString: {
                                format: '%b',
                                date: {
                                    $dateFromParts: {
                                        year: '$_id.year',
                                        month: '$_id.month',
                                        day: 1
                                    }
                                }
                            }
                        },
                        target: { $multiply: ['$income', 0.2] }, // 20% of income as target
                        actual: { $subtract: ['$income', '$expenses'] }
                    }
                }
            ]);

            res.json(progress);
        } catch (error) {
            res.status(500).json({
                error: 'Failed to retrieve savings progress',
                details: error.message
            });
        }
    }
}

module.exports = AnalyticsController;
