const express = require('express');
const router = express.Router();
const multer = require('multer');
const TransactionController = require('../controllers/transactionController');
const { authMiddleware } = require('../middleware/authMiddleware');
const { validationMiddleware, sanitizationMiddleware } = require('../middleware/validationMiddleware');
const { 
    createTransactionValidation, 
    updateTransactionValidation, 
    transactionQueryValidation 
} = require('../middleware/transactionValidation');
const { transactionRateLimit, antiFraudMiddleware } = require('../middleware/rateLimitingMiddleware');
const { fieldFilters } = require('../middleware/fieldFilterMiddleware');

// CSV uploads are parsed in memory and never written to disk
const csvUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 1024 * 1024, files: 1 },
    fileFilter: (req, file, cb) => {
        const isCsv = /\.csv$/i.test(file.originalname) || ['text/csv', 'application/vnd.ms-excel', 'text/plain'].includes(file.mimetype);
        cb(isCsv ? null : new Error('Only CSV files are allowed'), isCsv);
    }
});

// Protect all transaction routes
router.use(authMiddleware);
router.use(transactionRateLimit);
router.use(antiFraudMiddleware);

// Transaction Routes
router.post('/', sanitizationMiddleware, fieldFilters.transactionCreate, createTransactionValidation, validationMiddleware, TransactionController.createTransaction);
router.get('/', sanitizationMiddleware, fieldFilters.transactionQuery, transactionQueryValidation, validationMiddleware, TransactionController.getUserTransactions);
router.post('/import-csv', (req, res, next) => {
    csvUpload.single('file')(req, res, (uploadError) => {
        if (uploadError) {
            return res.status(400).json({ status: 'fail', message: uploadError.message });
        }
        next();
    });
}, TransactionController.importTransactionsFromCSV);
// Static routes must be registered before '/:id' so they aren't captured as an id
// (no field filter here: the body is { transactionIds, updateData } and the controller allowlists updateData itself)
router.patch('/bulk-update', sanitizationMiddleware, TransactionController.bulkUpdateTransactions);
// Support both PATCH and PUT for transaction updates
router.patch('/:id', sanitizationMiddleware, fieldFilters.transactionUpdate, updateTransactionValidation, validationMiddleware, TransactionController.updateTransaction);
router.put('/:id', sanitizationMiddleware, fieldFilters.transactionUpdate, updateTransactionValidation, validationMiddleware, TransactionController.updateTransaction); // Added PUT route
router.delete('/:id', sanitizationMiddleware, TransactionController.deleteTransaction);
router.get('/stats', sanitizationMiddleware, fieldFilters.transactionQuery, TransactionController.getTransactionStats);
router.get('/budget/:budgetId', sanitizationMiddleware, TransactionController.getTransactionsByBudget);
router.get('/status/:jobId', sanitizationMiddleware, TransactionController.getTransactionStatus);
router.get('/uncategorized', sanitizationMiddleware, TransactionController.getUncategorizedTransactions);
router.post('/bulk-delete', sanitizationMiddleware, TransactionController.bulkDeleteTransactions);

module.exports = router;
