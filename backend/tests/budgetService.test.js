const mongoose = require('mongoose');
const User = require('../models/User');
const Wallet = require('../models/Wallet');
const Category = require('../models/Category');
const Budget = require('../models/Budget');
const Transaction = require('../models/Transaction');
const BudgetService = require('../services/budgetService');
const { setupTestDB, teardownTestDB } = require('./testUtils');

describe('BudgetService', () => {
    let user;
    let wallet;
    let category;

    beforeAll(async () => {
        await setupTestDB();
        user = await User.create({ username: 'budgetsvc', email: 'budgetsvc@example.com', password: 'Passw0rd@Passw0rd', firstName: 'B', lastName: 'S' });
        wallet = await Wallet.create({ userId: user._id, name: 'Main', type: 'cash', balance: 1000 });
        category = await Category.create({ userId: user._id, name: 'Food', type: 'expense' });
    });

    afterAll(async () => {
        await teardownTestDB();
    });

    const makeBudget = (overrides = {}) => Budget.create({
        userId: user._id,
        name: 'Food',
        amount: 500,
        type: 'expense',
        period: 'monthly',
        startDate: new Date('2026-01-01T00:00:00.000Z'),
        endDate: new Date('2026-01-31T00:00:00.000Z'),
        walletId: wallet._id,
        category: category._id,
        ...overrides
    });

    describe('getNextPeriod', () => {
        it('starts the day after the old period and ends on the last day of the month', () => {
            const next = BudgetService.getNextPeriod(new Date(2026, 0, 31), 'monthly');
            expect(next.startDate.getMonth()).toBe(1);
            expect(next.startDate.getDate()).toBe(1);
            expect(next.endDate.getMonth()).toBe(1);
            expect(next.endDate.getDate()).toBe(28);
        });

        it('covers seven days for weekly and one day for daily', () => {
            const weekly = BudgetService.getNextPeriod(new Date(2026, 0, 7), 'weekly');
            expect(weekly.endDate.getDate() - weekly.startDate.getDate()).toBe(6);
            const daily = BudgetService.getNextPeriod(new Date(2026, 0, 7), 'daily');
            expect(daily.endDate.getTime()).toBe(daily.startDate.getTime());
        });
    });

    describe('updateBudgetSpent', () => {
        it('counts a transaction made later in the day on the budget end date', async () => {
            const budget = await makeBudget();
            await Transaction.create([
                { userId: user._id, type: 'expense', amount: 40, categoryId: category._id, walletId: wallet._id, budgetId: budget._id, description: 'first', date: new Date('2026-01-10T12:00:00.000Z') },
                { userId: user._id, type: 'expense', amount: 60, categoryId: category._id, walletId: wallet._id, budgetId: budget._id, description: 'last day', date: new Date('2026-01-31T18:30:00.000Z') },
                { userId: user._id, type: 'expense', amount: 99, categoryId: category._id, walletId: wallet._id, budgetId: budget._id, description: 'next month', date: new Date('2026-02-01T09:00:00.000Z') }
            ]);

            const updated = await BudgetService.updateBudgetSpent(budget._id);
            expect(updated.spent).toBe(100);
        });

        it('returns null for an unknown budget', async () => {
            expect(await BudgetService.updateBudgetSpent(new mongoose.Types.ObjectId())).toBeNull();
        });
    });

    describe('validateTransactionAgainstBudget', () => {
        it('accepts a transaction on the last day and rejects the day after', async () => {
            const budget = await makeBudget();
            const lastDay = await BudgetService.validateTransactionAgainstBudget(budget._id, { type: 'expense', amount: 10, date: '2026-01-31T20:00:00.000Z' });
            const dayAfter = await BudgetService.validateTransactionAgainstBudget(budget._id, { type: 'expense', amount: 10, date: '2026-02-01T00:00:00.000Z' });
            expect(lastDay.valid).toBe(true);
            expect(dayAfter.error).toBe('OUTSIDE_BUDGET_PERIOD');
        });

        it('rejects spending above what is left', async () => {
            const budget = await makeBudget({ spent: 480 });
            const result = await BudgetService.validateTransactionAgainstBudget(budget._id, { type: 'expense', amount: 50, date: '2026-01-15T00:00:00.000Z' });
            expect(result.error).toBe('EXCEEDS_BUDGET');
            expect(result.details.remaining).toBe(20);
        });
    });

    describe('autoRenewRecurringBudgets', () => {
        it('creates the next period with a fresh spent amount and retires the old budget', async () => {
            await Budget.deleteMany({});
            const old = await makeBudget({ endDate: new Date('2026-01-31T00:00:00.000Z'), spent: 300, rollover: { enabled: true, amount: 25 } });

            const renewed = await BudgetService.autoRenewRecurringBudgets();
            expect(renewed).toHaveLength(1);

            const next = await Budget.findById(renewed[0]);
            expect(next.spent).toBe(0);
            expect(next.rollover.enabled).toBe(true);
            expect(next.startDate.getTime()).toBeGreaterThan(old.endDate.getTime());
            expect((await Budget.findById(old._id)).isActive).toBe(false);
        });
    });
});
