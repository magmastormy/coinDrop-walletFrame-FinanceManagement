import axiosInstance from '../api/userAxios';

const API_URL = '/reports'; //DO NOT CHANGE THIS
const logError = console.error;
const logInfo = console.info;
const logWarn = console.warn;

class ReportService {
    async getReportTypes() {
        const response = await axiosInstance.get(`${API_URL}/types`);
        return response;
    }

    async generateReport(reportData) {
        const response = await axiosInstance.post(`${API_URL}/generate`, reportData);
        return response;
    }

    async getReportStatus(reportId) {
        const response = await axiosInstance.get(`${API_URL}/${reportId}/status`);
        return response;
    }

    async downloadReport(reportId) {
        try {
            logInfo(`[ReportService - downloadReport] Downloading report: ${reportId}`);
            const response = await axiosInstance.get(`${API_URL}/${reportId}/download`, {
                responseType: 'blob'
            });
            logInfo('[ReportService - downloadReport] Response:', response);
            
            // Make sure we have a valid blob
            if (response instanceof Blob) {
                logInfo('[ReportService - downloadReport] Received blob:', response.size, response.type);
                return response;
            } else {
                // If not a blob, try to create one
                logWarn('[ReportService - downloadReport] Response is not a Blob, attempting to create one');
                return new Blob([response], { 
                    type: 'application/octet-stream' 
                });
            }
        } catch (error) {
            logError('[ReportService - downloadReport] Error downloading report:', error);
            throw error;
        }
    }
}

export default new ReportService();
