const logger = require('../utils/logger');

const Transaction = require('../models/Transaction');
const Budget = require('../models/Budget');
const Wallet = require('../models/Wallet');
const mongoose = require('mongoose');
const PDFDocument = require('pdfkit');
const ExcelJS = require('exceljs');
const Report = require('../models/Report');
const { format } = require('@fast-csv/format');
// Using dynamic import for d3-node instead of require
const path = require('path');
const fs = require('fs').promises;
const { PDF_STYLES, EXCEL_STYLES, EXCEL_COLUMNS } = require('../utils/reportStyles');
const { storeReportMetadata, generateReportAsync } = require('../utils/reportGenerator');
const { saveBufferToFile } = require('../utils/fileUtils');
const isDev = process.env.NODE_ENV !== 'production';

class ReportController {
    /**
     * Main report generation handler
     */
    static async generateReport(req, res) {
        try {
            if (isDev) logger.debug('[ReportController] Report generation request received');
            const userId = req.user._id || req.user.userId;
            const reportType = req.body.type || req.body.reportType;
            const format = typeof req.body.format === 'string' ? req.body.format : '';
            const { startDate, endDate } = req.body;
            
            if (isDev) logger.debug(`[ReportController] Generating report type=${reportType} format=${format}`);
            
            // Validate input
            if (!reportType || !format) {
                return res.status(400).json({ error: 'Report type and format are required' });
            }
            
            try {
                // Create a new report record
                const report = new Report({
                    userId,
                    type: reportType,
                    format: format.toUpperCase(),
                    status: 'processing',
                    generatedAt: new Date()
                });
                
                await report.save();
                if (isDev) logger.debug('Report record created:', report._id);
                
                // Fetch data
                if (isDev) logger.debug('Fetching data for report...');
                const transactionQuery = { userId };
                if (startDate || endDate) {
                    transactionQuery.date = {};
                    if (startDate) transactionQuery.date.$gte = new Date(startDate);
                    if (endDate) transactionQuery.date.$lte = new Date(endDate);
                }

                const [transactions, wallets, budgets] = await Promise.all([
                    Transaction.find(transactionQuery),
                    Wallet.find({ userId, isActive: true }),
                    Budget.find({ userId })
                ]);
                
                if (isDev) logger.debug(`Data fetched: ${transactions.length} transactions, ${wallets.length} wallets, ${budgets.length} budgets`);
                
                // Calculate analytics
                const analytics = await this.calculateAnalytics(transactions, wallets, budgets, Boolean(startDate || endDate));
                
                if (isDev) logger.debug('Analytics calculated:', analytics);
                
                // Generate report content
                let reportContent;
                try {
                    if (format.toUpperCase() === 'PDF') {
                        if (isDev) logger.debug('Generating PDF report...');
                        reportContent = await this.generatePDFReport(analytics, reportType);
                    } else {
                        if (isDev) logger.debug('Generating Excel report...');
                        reportContent = await this.generateExcelReport(analytics, reportType);
                    }
                    
                    if (isDev) logger.debug(`Report content generated, size: ${reportContent.length} bytes`);
                    
                    // Create reports directory if it doesn't exist
                    const REPORTS_DIR = path.join(__dirname, '../reports');
                    await fs.mkdir(REPORTS_DIR, { recursive: true });
                    
                    // Save the file
                    const filePath = path.join(REPORTS_DIR, `${report._id}.${format.toUpperCase() === 'EXCEL' ? 'xlsx' : 'pdf'}`);
                    await fs.writeFile(filePath, reportContent);
                    
                    if (isDev) logger.debug('[ReportController] Report file persisted');
                    
                    // Update the report with the file path and status
                    report.filePath = filePath;
                    report.status = 'completed';
                    await report.save();
                    
                    if (isDev) logger.debug('Report record updated, status: completed');
                    
                    return res.json({
                        reportId: report._id,
                        status: 'success',
                        message: 'Report generated successfully'
                    });
                } catch (genError) {
                    logger.error('Report content generation error:', genError);
                    report.status = 'failed';
                    await report.save();
                    return res.status(500).json({ error: 'Failed to generate report content', details: genError.message });
                }
            } catch (dbError) {
                logger.error('Database operation error:', dbError);
                return res.status(500).json({ error: 'Database operation failed', details: dbError.message });
            }
        } catch (error) {
            logger.error('Report generation error:', error);
            res.status(500).json({ error: 'Failed to generate report', details: error.message });
        }
    }
    
    /**
     * Start async report generation process
     */
    static async startReportGeneration(reportId, userId, reportType, format) {
        try {
            // Fetch all necessary data
            const [transactions, wallets, budgets] = await Promise.all([
                Transaction.find({ userId }),
                Wallet.find({ userId, isActive: true }),
                Budget.find({ userId })
            ]);
            
            // Calculate analytics
            const analytics = await this.calculateAnalytics(transactions, wallets, budgets);
            
            // Generate report asynchronously
            await generateReportAsync(reportId, analytics, reportType, format);
        } catch (error) {
            logger.error('Report generation process error:', error);
            const report = await Report.findById(reportId);
            if (report) {
                report.status = 'failed';
                report.error = error.message;
                await report.save();
            }
        }
    }
    
    /**
     * Calculate analytics from user data
     */
    static async calculateAnalytics(transactions, wallets, budgets, hasPeriod = false) {
        const totalBalance = wallets.reduce((sum, wallet) => sum + (wallet.balance || 0), 0);
        const now = new Date();

        // An explicit period was already applied in the query, otherwise report the current month
        const currentMonthTransactions = hasPeriod ? transactions : transactions.filter(t => {
            const transactionDate = new Date(t.date);
            return transactionDate.getMonth() === now.getMonth() &&
                transactionDate.getFullYear() === now.getFullYear();
        });

        const monthlyExpenses = currentMonthTransactions
            .filter(t => t.type === 'expense')
            .reduce((sum, t) => sum + (t.amount || 0), 0);

        const monthlyIncome = currentMonthTransactions
            .filter(t => t.type === 'income')
            .reduce((sum, t) => sum + (t.amount || 0), 0);

        const budgetRows = budgets.map(budget => {
            const amount = budget.amount || 0;
            const spent = budget.spent || 0;
            return {
                category: budget.name,
                budget: amount,
                spent,
                remaining: amount - spent,
                percentUsed: amount > 0 ? Math.round((spent / amount) * 1000) / 10 : 0
            };
        });

        const byMonth = {};
        transactions.forEach(t => {
            const date = new Date(t.date);
            const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
            byMonth[key] = byMonth[key] || { month: key, income: 0, expenses: 0, savings: 0 };
            if (t.type === 'income') byMonth[key].income += t.amount || 0;
            if (t.type === 'expense') byMonth[key].expenses += t.amount || 0;
        });
        const monthlyRows = Object.keys(byMonth).sort().slice(-12).map(key => ({
            ...byMonth[key],
            savings: byMonth[key].income - byMonth[key].expenses
        }));

        return {
            totalBalance,
            monthlyExpenses,
            monthlyIncome,
            savingsRate: monthlyIncome > 0 ? ((monthlyIncome - monthlyExpenses) / monthlyIncome) * 100 : 0,
            wallets: wallets.length,
            budgets: budgets.length,
            transactions: transactions.length,
            budgetRows,
            monthlyRows
        };
    }

    /**
     * Generate PDF report
     */
    static async generatePDFReport(analytics, reportType) {
        return new Promise((resolve, reject) => {
            try {
                const doc = new PDFDocument();
                const buffers = [];
                
                // Collect PDF data chunks
                doc.on('data', chunk => buffers.push(chunk));
                doc.on('error', reject);
                
                // Add header
                doc.fontSize(PDF_STYLES.header.fontSize)
                    .text('Financial Report', { align: PDF_STYLES.header.align });
                doc.moveDown();
                
                // Add date and report type
                doc.fontSize(PDF_STYLES.normal.fontSize)
                    .text(`Generated on: ${new Date().toLocaleDateString()}`);
                doc.moveDown();
                
                doc.fontSize(PDF_STYLES.subheader.fontSize)
                    .text(`Report Type: ${reportType}`, { align: PDF_STYLES.subheader.align });
                doc.moveDown();
                
                // Add financial overview
                doc.fontSize(PDF_STYLES.section.fontSize)
                    .text('Financial Overview', { underline: true });
                doc.moveDown();
                
                // Add financial data
                doc.fontSize(PDF_STYLES.normal.fontSize);
                doc.text(`Total Balance: $${analytics.totalBalance?.toFixed(2) ?? '0.00'}`);
                doc.text(`Monthly Income: $${analytics.monthlyIncome?.toFixed(2) ?? '0.00'}`);
                doc.text(`Monthly Expenses: $${analytics.monthlyExpenses?.toFixed(2) ?? '0.00'}`);
                doc.text(`Savings Rate: ${analytics.savingsRate?.toFixed(1) ?? '0'}%`);

                if (reportType === 'budget-analysis') {
                    doc.moveDown();
                    doc.fontSize(PDF_STYLES.section.fontSize).text('Budget Analysis', { underline: true });
                    doc.moveDown();
                    doc.fontSize(PDF_STYLES.normal.fontSize);
                    if (!analytics.budgetRows?.length) {
                        doc.text('No budgets found');
                    }
                    (analytics.budgetRows || []).forEach(row => {
                        doc.text(`${row.category || 'Budget'}: $${row.spent.toFixed(2)} of $${row.budget.toFixed(2)} (${row.percentUsed}% used)`);
                    });
                }

                if (reportType === 'savings-report') {
                    doc.moveDown();
                    doc.fontSize(PDF_STYLES.section.fontSize).text('Monthly Savings', { underline: true });
                    doc.moveDown();
                    doc.fontSize(PDF_STYLES.normal.fontSize);
                    if (!analytics.monthlyRows?.length) {
                        doc.text('No transactions found');
                    }
                    (analytics.monthlyRows || []).forEach(row => {
                        doc.text(`${row.month}: income $${row.income.toFixed(2)}, expenses $${row.expenses.toFixed(2)}, saved $${row.savings.toFixed(2)}`);
                    });
                }
                
                // Finalize PDF
                doc.end();
                
                // Return buffer when complete
                doc.on('end', () => {
                    const pdfBuffer = Buffer.concat(buffers);
                    resolve(pdfBuffer);
                });
            } catch (error) {
                reject(error);
            }
        });
    }
    
    /**
     * Generate Excel report
     */
    static async generateExcelReport(analytics, reportType) {
        const workbook = new ExcelJS.Workbook();
        const worksheet = workbook.addWorksheet('Financial Report');
        
        // Set columns based on report type
        worksheet.columns = EXCEL_COLUMNS[reportType] || EXCEL_COLUMNS['financial-summary'];
        
        // Add header
        const headerRow = worksheet.addRow(['Financial Report']);
        headerRow.font = EXCEL_STYLES.header.font;
        headerRow.alignment = EXCEL_STYLES.header.alignment;
        
        // Add date
        worksheet.addRow(['Generated on:', new Date().toLocaleDateString()]);
        worksheet.addRow([]);
        
        // Add content based on report type
        const subheaderRow = worksheet.addRow([`${reportType.split('-').map(word => 
            word.charAt(0).toUpperCase() + word.slice(1)).join(' ')}`]);
        subheaderRow.font = EXCEL_STYLES.subheader.font;
        
        worksheet.addRow([]);
        
        // Add data rows
        if (reportType === 'financial-summary') {
            worksheet.addRow(['Total Balance', `$${analytics.totalBalance?.toFixed(2) ?? '0.00'}`]);
            worksheet.addRow(['Monthly Income', `$${analytics.monthlyIncome?.toFixed(2) ?? '0.00'}`]);
            worksheet.addRow(['Monthly Expenses', `$${analytics.monthlyExpenses?.toFixed(2) ?? '0.00'}`]);
            worksheet.addRow(['Savings Rate', `${analytics.savingsRate?.toFixed(1) ?? '0'}%`]);
        }

        // Rows are keyed by the EXCEL_COLUMNS of the report type
        if (reportType === 'budget-analysis') {
            (analytics.budgetRows || []).forEach(row => worksheet.addRow(row));
        }

        if (reportType === 'savings-report') {
            (analytics.monthlyRows || []).forEach(row => worksheet.addRow(row));
        }
        
        return workbook.xlsx.writeBuffer();
    }

    static async generateSVGChart(data, type = 'bar') {
        try {
            // Dynamically import d3-node
            const D3NodeModule = await import('d3-node');
            const D3Node = D3NodeModule.default;
            
            const d3n = new D3Node();
            const d3 = d3n.d3;
            
            // Set dimensions
            const width = 600;
            const height = 400;
            const margin = { top: 20, right: 20, bottom: 30, left: 40 };
            
            // Create SVG
            const svg = d3n.createSVG(width, height);
            
            // Reference the chart styling from your frontend components
            // See: src/components/Budget/budgetCharts.jsx lines 51-54
            const colors = data.labels.map((_, index) => {
                const hue = (index * 137.5) % 360;
                return `hsl(${hue}, 70%, 50%)`;
            });

            if (type === 'bar') {
                // Create bar chart using similar styling to:
                // src/components/Dashboard/dashboardBarChart.jsx lines 84-97
                const x = d3.scaleBand()
                    .range([margin.left, width - margin.right])
                    .padding(0.1);

                const y = d3.scaleLinear()
                    .range([height - margin.bottom, margin.top]);

                x.domain(data.labels);
                y.domain([0, d3.max(data.values)]);

                // Add bars
                svg.selectAll('rect')
                    .data(data.values)
                    .enter()
                    .append('rect')
                    .attr('x', (d, i) => x(data.labels[i]))
                    .attr('y', d => y(d))
                    .attr('width', x.bandwidth())
                    .attr('height', d => height - margin.bottom - y(d))
                    .attr('fill', (d, i) => colors[i]);
            }

            return d3n.svgString();
        } catch (error) {
            logger.error('Error generating SVG chart:', error);
            throw error;
        }
    }
}

module.exports = ReportController;

